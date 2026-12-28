/**
 * Helpers that somebody has described in a file (plan §8.3): `NAME.md` with a head (`name`, `description`, `tools`, `model`, `effort`) and its
 * instructions below it. The form is the one that other programs have for such files too. Nothing here says that one may work: the person's yes,
 * the models and the rights are looked at by whoever starts it. What is wrong with a file is kept beside it, so that a list can say so.
 */
import { oneLine } from "@harness/tools";
import { headed, textOf } from "./header.ts";
import { below, type Source } from "./source.ts";

export interface FoundHelper {
  /** As a person types it behind the `@`. Of a file without a usable name it is the name of the file. */
  readonly name: string;
  /** When it fits, in one sentence. */
  readonly description: string;
  /** What it may use, in the words of the file. Null: the file says nothing about it. */
  readonly tools: readonly string[] | null;
  /** Null: the model of whoever asks it. */
  readonly model: string | null;
  readonly effort: string | null;
  readonly instructions: string;
  readonly path: string;
  /** Of the file as it lies there. */
  readonly sha256: string;
  /** Why it cannot be used, or null. */
  readonly problem: string | null;
}

/** Where programs like this one keep the helpers of a project. */
export const HELPER_FOLDERS = [".agents/agents", ".claude/agents"];
const NAME = /^[\p{L}\p{N}_](?:[\p{L}\p{N}_-]*[\p{L}\p{N}_])?$/u;
/** Some letters are never seen, so two names could look the same. */
const UNSEEN = /\p{Default_Ignorable_Code_Point}/u;
/** `tools`, however it is written, and the names under which other programs take tools away or give them. */
const ABOUT_TOOLS = /^\s*["']?(?:(?:dis)?allowed[-_]?)?tools["']?\s*:/iu;
const COUNTS = /^tools:(?:[ \t]|$)/u;
/** What stands below such a line is a text of several lines. */
const TEXT_BEGINS = /^[\w-]+:[ \t]+[|>][+-]?\d?[ \t]*$/u;
const MOST = { name: 64, description: 300, instructions: 20_000, word: 200 } as const;
/** In the files of others: the model of whoever asks. */
const SAME_MODEL = "inherit";

/** In the order of their names. Two files with one name are both there, and whoever lists them says which one counts. */
export async function helpersOf(
  source: Source,
  places: readonly string[] = HELPER_FOLDERS,
): Promise<FoundHelper[]> {
  const all: FoundHelper[] = [];
  for (const place of places)
    for (const file of await source.files(place, 0)) {
      if (!file.endsWith(".md")) continue;
      const text = await source.text(below(place, file));
      if (text !== null) all.push({ ...helperIn(text.text, file), ...whereOf(text) });
    }
  return all.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

const whereOf = ({ path, sha256 }: { readonly path: string; readonly sha256: string }) => ({
  path,
  sha256,
});

/** What the text of such a file says. */
export function helperIn(text: string, file: string): Omit<FoundHelper, "path" | "sha256"> {
  const { head, body, lines } = headed(text);
  const byFile = file.slice(0, -".md".length).normalize("NFC");
  const said = textOf(head, "name").normalize("NFC").trim();
  const name = said === "" ? byFile : said;
  const word = (key: string): string | null => oneLine(textOf(head, key), MOST.word).trim() || null;
  const model = word("model");
  const instructions = body.trim();
  const description = oneLine(textOf(head, "description"), MOST.description);
  const problems = [
    ...([...name].length <= MOST.name && isName(name)
      ? []
      : ["it has no usable name: letters, digits, - and _, at most 64"]),
    ...(description === "" ? ["it has no description, so nobody would know when it fits"] : []),
    ...(instructions === "" ? ["it has no instructions below its head"] : []),
    ...([...instructions].length <= MOST.instructions
      ? []
      : [`its instructions are longer than ${MOST.instructions} letters`]),
    ...oddToolsIn(lines),
  ];
  return {
    ...{ name: isName(name) ? name : oneLine(byFile, MOST.name), description, instructions },
    tools: toolsIn(head.get("tools")),
    model: model === SAME_MODEL ? null : model,
    effort: word("effort"),
    problem: problems[0] ?? null,
  };
}

const isName = (text: string): boolean => NAME.test(text) && !UNSEEN.test(text);

/** Without its line about tools a helper has all that the run has. So a line that means to take some away and does not count is a fault. */
function oddToolsIn(lines: readonly string[]): string[] {
  let isInText = false;
  const about = lines.filter((line) => {
    if (isInText && /^(?:[ \t]|$)/u.test(line)) return false;
    isInText = TEXT_BEGINS.test(line);
    return ABOUT_TOOLS.test(line);
  });
  const odd = about.find((line) => !COUNTS.test(line)) ?? about[1];
  return odd === undefined
    ? []
    : [
        `a line of its head does not count here (${oneLine(odd.trim(), 60)}). Say once which tools it may use, as tools: read, search`,
      ];
}

/** A list, or words with commas between them. An empty one is no tool at all, and not all of them. */
function toolsIn(value: string | readonly string[] | undefined): readonly string[] | null {
  if (value === undefined) return null;
  const words = typeof value === "string" ? value.split(",") : value;
  return words.map((one) => oneLine(one, MOST.word).trim()).filter((one) => one !== "");
}
