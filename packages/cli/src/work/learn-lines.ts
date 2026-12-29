/** The lines that a person reads about a lesson: before it is tried, when it was stopped or broke off, and what came of it. Each in their language. */
import { BRAND } from "@harness/protocol";
import type { Learned, LearnedCode, LessonToTry } from "@harness/runtime";
import { oneLine } from "@harness/tools/text";
import { codeOf } from "../cause.ts";
import type { Language } from "../history/language.ts";
import type { LearnWords } from "../history/learn-words.ts";
import { wordsIn } from "../history/words.ts";
import type { Output } from "../output.ts";
import { SKILLS_FLAG } from "../parts/skill.ts";
import { hung, type Look } from "../show/look.ts";
import { type Ground, TRIAL_CAPS, type Trial } from "./room.ts";

/** A line of the learner is only good to know. What belongs to the line above it stands below its words, so that it can be copied. */
export const quietly =
  (output: Output, look: Look): Trial["note"] =>
  (text) =>
    output.note(look.quiet(text.startsWith("  ") ? text : `· ${text}`));

export const languageIn = (text: string): Language =>
  /\p{Script=Greek}/u.test(text) ? "el" : "en";

/** Two tries, each with all its limits. */
const TRIES = 2;
const MINUTE = 60_000;

/** What a person hears before anything is tried: the lesson, how long it takes at most and what it costs, and how to end it. */
export function beforeLines(
  { line, language, isFromWork }: LessonToTry,
  { model, project }: Ground,
): string[] {
  const words = wordsIn(language).learn;
  const numbers = language === "el" ? "el-GR" : "en-US";
  const tokens = (TRIES * TRIAL_CAPS.max_tokens).toLocaleString(numbers);
  const minutes = (TRIES * TRIAL_CAPS.max_wall_ms) / MINUTE;
  // What the harness has seen in its own work is no word of the person.
  const what = isFromWork ? words.seen : words.heard;
  const lines = [what, `  ${line}`, words.tries, words.costs(minutes, tokens, model.name)];
  if (!model.isLocal) {
    const most = (TRIES * TRIAL_CAPS.max_cost_usd).toFixed(2);
    lines.push(model.info.price === null ? words.noPrice : words.price(most));
  }
  const missing = project.changed.length;
  if (missing > 0) lines.push(words.leftOut(missing));
  return [...lines, words.isFree];
}

/** The words of the lesson, so that `learn` can take them again. A shell runs what stands between backticks, so they are not in it. */
export const laterLines = (line: string, words: LearnWords): string[] => [
  words.tryLater,
  `  ${BRAND.command} learn '${line.replace(/[`'"]/g, "")}'`,
];

export const brokeLines = (what: string, error: unknown, language: Language): string[] => [
  what,
  wordsIn(language).learn.forReport(codeOf(error)),
];

/** An error that nobody expects has its code for a report. The other codes have a sentence that says it better. */
const WITH_CODE: ReadonlySet<LearnedCode> = new Set<LearnedCode>(["learning_failed", "proposed"]);

/** What came of a lesson: the sentence, the text of the rule, and how to say yes to exactly that text. */
export function learnedLines(learned: Learned, { width }: Pick<Look, "width">): string[] {
  const { code, explanation, language, where, digest, error, proposal } = learned;
  const words = wordsIn(language).learn;
  const lines = hung(explanation, width - 4).split("\n");
  if (where !== null && digest !== null) lines.push(...yesLines(where, digest, words));
  else if (where !== null && proposal === null) lines.push(words.isAt(where));
  if (error !== null && WITH_CODE.has(code)) lines.push(words.forReport(error));
  const opens = OPENS[code];
  if (opens !== undefined) lines.push(words.toAllow, `  ${BRAND.command} ${opens}`);
  if (proposal === null) return lines;
  const { artifact_id, sha256, line, is_new, instead_of, kind, not_run, beside } = proposal;
  const title =
    kind === "skill"
      ? [words.changedSkill, words.newSkill][Number(is_new)]
      : [words.changedRule, words.newRule][Number(is_new)];
  lines.push(title ?? "", ...line.split("\n").map((one) => `  ${one}`));
  if (instead_of.length > 0) lines.push(words.insteadOf, ...instead_of.map((one) => `  ${one}`));
  if (not_run.length > 0)
    lines.push(words.notRun, ...not_run.map((one) => `  ${oneLine(one, 200)}`));
  if (beside !== null) lines.push(words.beside, `  ${beside}`);
  return [...lines, ...yesLines(artifact_id, sha256, words)];
}

/** What opens the switch that was in the way. */
const OPENS: { readonly [code in LearnedCode]?: string } = {
  switched_off: "learn on",
  changes_are_off: "learn on",
  skills_are_off: `flags set ${SKILLS_FLAG.flag_id} on`,
};

/** The digest goes along, so the yes is to exactly the text that was tried. A skill is compared before anybody is asked about it. */
const yesLines = (artifact_id: string, sha256: string, words: LearnWords): string[] => [
  artifact_id.startsWith("skill.") ? words.skillFirst : words.sayYes,
  `  ${BRAND.command} learn yes ${artifact_id} ${sha256}`,
];

/** Codes that are not worth a line after each run: nothing was asked, or nothing was there to look at. */
const QUIET: ReadonlySet<LearnedCode> = new Set([
  "learning_is_off",
  "not_of_a_person",
  "no_correction",
]);

/** Whether the answer after a run is worth a line. A run without a correction says nothing. */
export const isWorthALine = ({ code }: Learned): boolean => !QUIET.has(code);

/** Codes that say that what was asked for was not even tried, so the command ends with a failed check. */
export const NOT_TRIED: ReadonlySet<LearnedCode> = new Set<LearnedCode>([
  "learning_failed",
  "nothing_against_it",
  "no_room",
  "no_copy",
  "model_is_gone",
  "computer_busy",
  "budget_is_out",
]);
