/** The skills in words, in English and in Greek. */
import { BRAND } from "@harness/protocol";
import { oneLine } from "@harness/tools";
import type { SkillRow, SkillRows, SkillSource } from "../work/skills.ts";
import { count, fit, type Look, localTime, table, wrapped } from "./look.ts";

const run = BRAND.command;
/** Of the folders that are no usable skill. The rest is counted. */
const MOST_PROBLEMS = 3;
const NARROW = 60;

const EN = {
  sources: {
    project: "project",
    own: "yours",
    installed: "installed",
    harness: "harness",
  } as Readonly<Record<SkillSource, string>>,
  skills: (n: number, all: number) =>
    `${count(n, "skill")}. The lines of those of the project add ${count(all, "token")} to every request; every other skill costs only when it is used.`,
  line: (tokens: number) => (tokens === 0 ? "no line" : count(tokens, "token")),
  never: "never used",
  uncounted: "not counted",
  used: (at: string, times: number) => `${at}, ${times === 1 ? "once" : `${times} times`}`,
  locked: "locked",
  observe:
    "Whether a skill is used is not counted now, because the harness does not look at tasks that have ended. To count from now on:",
  toLock: "To keep the harness from proposing a change of one:",
  away: (names: string) => `Put away: ${names}`,
  problems: (n: number) => `! ${count(n, "folder or name", "folders or names")} cannot be used:`,
  isLocked: (name: string) =>
    `${name} is locked: the harness proposes no change of it and does not put it away. To let it go:`,
  isFree: (name: string) =>
    `${name} is not locked any more. The harness may propose a change of it again.`,
  isAway: (name: string) =>
    `${name} is put away, with every byte of it. No task gets it now. To bring it back:`,
  isBack: (name: string) =>
    `${name} is back as it was. The days in which nobody uses it count from today.`,
  toBring: "To bring one back:",
};

const EL: typeof EN = {
  sources: {
    project: "έργο",
    own: "δικό σου",
    installed: "εγκατάσταση",
    harness: "harness",
  },
  skills: (n, all) =>
    `${count(n, "skill", "skills")}. Οι γραμμές όσων είναι του έργου προσθέτουν ${count(all, "token")} σε κάθε αίτημα. Κάθε άλλο κοστίζει μόνο όταν χρησιμοποιείται.`,
  line: (tokens) => (tokens === 0 ? "χωρίς γραμμή" : count(tokens, "token")),
  never: "ποτέ",
  uncounted: "δεν μετριέται",
  used: (at, times) => `${at}, ${times === 1 ? "μία φορά" : `${times} φορές`}`,
  locked: "κλειδωμένο",
  observe:
    "Η χρήση των skills δεν μετριέται τώρα, γιατί το harness δεν κοιτάζει τις εργασίες που τελείωσαν. Για να μετριέται από εδώ και πέρα:",
  toLock: "Για να μην προτείνει το harness αλλαγή σε ένα:",
  away: (names) => `Στην άκρη: ${names}`,
  problems: (n) =>
    `! ${n === 1 ? "1 φάκελος ή όνομα δεν χρησιμοποιείται" : `${n} φάκελοι ή ονόματα δεν χρησιμοποιούνται`}:`,
  isLocked: (name) =>
    `Το ${name} κλειδώθηκε: το harness δεν προτείνει αλλαγή του και δεν το βάζει στην άκρη. Για να το αφήσεις:`,
  isFree: (name) =>
    `Το ${name} δεν είναι πια κλειδωμένο. Το harness μπορεί πάλι να προτείνει αλλαγή του.`,
  isAway: (name) =>
    `Το ${name} μπήκε στην άκρη, με κάθε byte του. Καμία εργασία δεν το παίρνει τώρα. Για να γυρίσει:`,
  isBack: (name) => `Το ${name} γύρισε όπως ήταν. Οι μέρες χωρίς χρήση μετρούν από σήμερα.`,
  toBring: "Για να γυρίσει ένα πίσω:",
};

const wordsIn = ({ language }: Look) => (language === "el" ? EL : EN);

export function skillsText({ counts_use, skills, away, problems }: SkillRows, look: Look): string {
  const [words, { width }] = [wordsIn(look), look];
  const use = ({ uses, last_used_utc }: SkillRow): string => {
    if (uses === null) return words.uncounted;
    return last_used_utc === null ? words.never : words.used(localTime(last_used_utc), uses);
  };
  const rows = skills.map((one) => {
    const [line, state] = [
      words.line(one.line_tokens),
      `${use(one)}${one.is_locked ? `, ${words.locked}` : ""}`,
    ];
    // On a narrow terminal the last column goes below the others, and there it has room for both.
    const last = width < NARROW ? [`${line}, ${state}`] : [line, state];
    return [fit(one.name, 28), words.sources[one.source], ...last];
  });
  const lines = skills.reduce((sum, { line_tokens }) => sum + line_tokens, 0);
  const free = skills.find(({ source, is_locked }) => !isAFile(source) && !is_locked);
  return [
    wrapped(words.skills(skills.length, lines), width),
    table(rows, width),
    ...(counts_use ? [] : [wrapped(words.observe, width), `  ${run} flags set evolve.observe on`]),
    ...(free === undefined
      ? []
      : [wrapped(words.toLock, width), `  ${run} skills lock ${free.name}`]),
    ...(away.length === 0
      ? []
      : [
          wrapped(words.away(away.join(", ")), width),
          wrapped(words.toBring, width),
          `  ${run} skills restore ${away[0]?.replace(/^skill\./u, "")}`,
        ]),
    ...(problems.length === 0
      ? []
      : [
          look.warn(wrapped(words.problems(problems.length), width)),
          ...problems
            .slice(0, MOST_PROBLEMS)
            .map(({ where, reason }) => wrapped(oneLine(`${where}: ${reason}`, 300), width, "  ")),
        ]),
  ].join("\n");
}

const isAFile = (source: SkillSource): boolean => source === "project" || source === "own";

export function lockText(name: string, isLocked: boolean, look: Look): string {
  const [words, { width }] = [wordsIn(look), look];
  if (!isLocked) return wrapped(words.isFree(name), width);
  return `${wrapped(words.isLocked(name), width)}\n  ${run} skills unlock ${name}`;
}

export function movedText(name: string, isAway: boolean, look: Look): string {
  const [words, { width }] = [wordsIn(look), look];
  if (!isAway) return wrapped(words.isBack(name), width);
  return `${wrapped(words.isAway(name), width)}\n  ${run} skills restore ${name}`;
}
