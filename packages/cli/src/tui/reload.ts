/**
 * `/reload` (plan §7.7): the settings of the terminal, the keys and the commands and skills are read anew, without leaving the program, and the
 * person reads what is another one now. What a task may do is no part of it: a task that works keeps what it began with, and the rules of
 * the person are read by the kernel for each question anyway.
 */
import { byForm, oneLine } from "@harness/tools";
import { type Language, languageOf } from "../history/language.ts";
import { type Palette, TONES, type ToneName } from "../show/palette.ts";
import type { Desk } from "./desk.ts";
import { keyName, type TerminalSettings } from "./settings.ts";
import type { OwnText } from "./slash.ts";

export interface Changed {
  readonly name: string;
  readonly before: string;
  readonly now: string;
  /** It counts when the program begins the next time: the terminal has been set up already. */
  readonly isLater: boolean;
}

const LATER: ReadonlySet<string> = new Set(["mouse", "banner", "reader"]);

export function changesOf(before: TerminalSettings, now: TerminalSettings): Changed[] {
  const [old, fresh] = [flat(before), flat(now)];
  return Object.entries(fresh).flatMap(([name, value]) =>
    old[name] === value
      ? []
      : [{ name, before: old[name] ?? "", now: value, isLater: LATER.has(name) }],
  );
}

const flat = ({ keys, line, ...rest }: TerminalSettings): Record<string, string> => ({
  ...Object.fromEntries(Object.entries(rest).map(([name, value]) => [name, String(value)])),
  ...Object.fromEntries(Object.entries(keys).map(([act, key]) => [`keys.${act}`, keyName(key)])),
  line: line.join(" "),
});

/** A theme keeps its name when its file gets other colors. */
export function colorChanges(before: Palette | null, now: Palette | null): Changed[] {
  if (before === null || now === null || before.name !== now.name) return [];
  const text = (palette: Palette, name: ToneName) => `${name} ${palette[name]?.hex ?? "–"}`;
  return TONES.filter((name) => before[name]?.hex !== now[name]?.hex).map((name) => ({
    name: `theme ${now.name}`,
    before: text(before, name),
    now: text(now, name),
    isLater: false,
  }));
}

const WORDS = {
  en: {
    later: "from the next start of the program",
    added: "new",
    gone: "gone",
    another: "changed",
    same: "nothing is another one than before",
    stays: "the task that works keeps the commands, skills and rights that it began with",
    model: "model of the next task",
    none: "none",
  },
  el: {
    later: "από το επόμενο ξεκίνημα του προγράμματος",
    added: "νέα",
    gone: "έφυγαν",
    another: "άλλαξαν",
    same: "τίποτα δεν άλλαξε από πριν",
    stays:
      "η δουλειά που τρέχει κρατά τις εντολές, τα skills και τα δικαιώματα με τα οποία ξεκίνησε",
    model: "μοντέλο της επόμενης δουλειάς",
    none: "κανένα",
  },
} as const satisfies Record<Language, unknown>;

export interface Reloaded {
  readonly settings: readonly Changed[];
  readonly texts: { readonly before: readonly OwnText[]; readonly now: readonly OwnText[] };
  readonly model: { readonly before: string | null; readonly now: string | null };
  readonly isWorking: boolean;
}

export function reloadedText(
  { settings, texts, model, isWorking }: Reloaded,
  language: Language,
): string {
  const words = WORDS[language];
  const lines = settings.map(
    ({ name, before, now, isLater }) =>
      `${name}: ${before} → ${now}${isLater ? ` (${words.later})` : ""}`,
  );
  const nameOf = ({ home, name }: OwnText) => `/${home}:${name}`;
  const [old, fresh] = [texts.before, texts.now].map(
    (all) => new Map(all.map((one) => [nameOf(one), one.description])),
  ) as [Map<string, string>, Map<string, string>];
  const say = (what: string, names: readonly string[]) => {
    if (names.length > 0)
      lines.push(`${what}: ${names.map((one) => oneLine(byForm(one), 80)).join(", ")}`);
  };
  say(
    words.added,
    [...fresh.keys()].filter((name) => !old.has(name)),
  );
  say(
    words.gone,
    [...old.keys()].filter((name) => !fresh.has(name)),
  );
  say(
    words.another,
    [...fresh.keys()].filter((name) => old.has(name) && old.get(name) !== fresh.get(name)),
  );
  if (model.before !== model.now)
    lines.push(`${words.model}: ${model.before ?? words.none} → ${model.now ?? words.none}`);
  if (lines.length === 0) lines.push(words.same);
  if (isWorking) lines.push(words.stays);
  return lines.map((line) => `/reload · ${line}`).join("\n");
}

export async function reload(desk: Desk): Promise<void> {
  desk.view.note(reloadedText(await desk.reload(), languageOf(desk.env)));
}
