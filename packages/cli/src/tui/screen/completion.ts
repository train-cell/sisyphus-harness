/** What Tab offers: the commands with what comes after them, files of the project, and after `@` what can go along with the words. */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { type AutocompleteItem, CombinedAutocompleteProvider } from "@earendil-works/pi-tui";
import { mentionsIn } from "../../work/attach.ts";
import { asSigns } from "../signs.ts";
import type { Completion } from "../slash.ts";

/** Words that a command takes. Everything else is free text. */
const TAKES: Readonly<Record<string, readonly string[]>> = {
  mode: ["ask", "plan", "accept-edits", "worktree"],
  budget: ["small", "balanced", "large"],
  background: ["on", "off"],
};

/** What Tab offers goes into the line as it is, and the line would hand it on to the terminal. So a name that would act there is left out. */
class SafeNames extends CombinedAutocompleteProvider {
  readonly #root: string;
  readonly #columns: () => number;

  constructor(
    commands: ConstructorParameters<typeof CombinedAutocompleteProvider>[0],
    root: string,
    columns: () => number,
  ) {
    super(commands, root, null);
    this.#root = root;
    this.#columns = columns;
  }

  override async getSuggestions(
    ...asked: Parameters<CombinedAutocompleteProvider["getSuggestions"]>
  ): ReturnType<CombinedAutocompleteProvider["getSuggestions"]> {
    const [lines, line, column] = asked;
    const typed = AT.exec((lines[line] ?? "").slice(0, column))?.[1];
    const found =
      typed === undefined
        ? await super.getSuggestions(...asked)
        : { items: await namesAfter(typed, this.#root), prefix: typed };
    if (found === null) return null;
    const items = found.items.filter(({ value }) => asSigns(value) === value);
    if (items.length === 0) return null;
    return { ...found, items: this.#columns() < NARROW ? items.map(inOneColumn) : items };
  }
}

/** The list has no second column at 40 columns and below, and little room in one a bit wider. There the help stands right behind the name. */
const NARROW = 48;
const inOneColumn = ({ description, ...item }: AutocompleteItem): AutocompleteItem =>
  description === undefined ? item : { ...item, label: `${item.label} · ${description}` };

/** A word that begins with `@`, up to the cursor. A name in quotes can have a blank. */
const AT = /(?:^|[\s(])(@(?:"[^"]*|[^\s"]*))$/u;
const MOST_NAMES = 50;

/** The names of the project that go on with what was typed, one folder at a time. Nothing when it is a whole name already: then Enter sends. */
async function namesAfter(typed: string, root: string): Promise<AutocompleteItem[]> {
  const isQuoted = typed.startsWith('@"');
  const path = typed.slice(isQuoted ? 2 : 1).normalize("NFC");
  const folder = path.slice(0, path.lastIndexOf("/") + 1);
  const begins = path.slice(folder.length);
  if (path.startsWith("/") || path.startsWith("~") || folder.split("/").includes("..")) return [];
  // intentionally ignored: a folder that is not there has no names to offer
  const entries = await readdir(join(root, folder), { withFileTypes: true }).catch(() => []);
  const names = [
    ...entries
      .filter(({ name }) => name !== ".git" && (begins.startsWith(".") || !name.startsWith(".")))
      .map((entry) => `${entry.name.normalize("NFC")}${entry.isDirectory() ? "/" : ""}`),
    ...(folder === "" ? ["diff", "staged"] : []),
  ].filter((name) => name.toLowerCase().startsWith(begins.toLowerCase()));
  if (names.includes(begins)) return [];
  return [...new Set(names)]
    .sort((a, b) => (a < b ? -1 : 1))
    .slice(0, MOST_NAMES)
    .flatMap((name) => {
      const whole = `${folder}${name}`;
      const values = [...(isQuoted ? [] : [`@${whole}`]), `@"${whole}"`];
      const value = values.find((word) => isRead(word, whole));
      return value === undefined ? [] : [{ value, label: name }];
    });
}

/** Whether the word means this name when it is read in a message. Without quotes it ends at a bracket, for example. */
function isRead(word: string, name: string): boolean {
  const [one, ...more] = mentionsIn(word);
  return one?.name === name && one.lines === null && more.length === 0;
}

export function completionFor(
  known: readonly Completion[],
  root: string,
  changed: () => readonly string[],
  columns: () => number = () => Number.POSITIVE_INFINITY,
): CombinedAutocompleteProvider {
  // A name of two words is offered after its first one.
  const [single, double] = [false, true].map((isDouble) =>
    known.filter(({ name }) => name.includes(" ") === isDouble),
  );
  const commands = (single ?? []).map(({ name, takes, summary }) => {
    const words = (): AutocompleteItem[] => [
      ...(double ?? [])
        .filter((other) => other.name.startsWith(`${name} `))
        .map((other) => itemOf(other.name.slice(name.length + 1), other.summary)),
      ...(TAKES[name] ?? []).map((word) => itemOf(word)),
      ...(name === "diff" ? changed().map((path) => itemOf(path)) : []),
    ];
    return {
      name,
      description: summary,
      ...(takes === "" ? {} : { argumentHint: takes }),
      getArgumentCompletions: (typed: string) => {
        const found = words().filter(({ value }) => value.startsWith(typed));
        return found.length === 0 ? null : found;
      },
    };
  });
  return new SafeNames(commands, root, columns);
}

const itemOf = (value: string, description?: string): AutocompleteItem => ({
  value,
  label: value,
  ...(description === undefined ? {} : { description }),
});
