/** The changes that the harness has made in itself, as a person asks about them (plan §4 rule 6, §10.1, Appendix J4). */
import { type AnyChange, isDamaged, isLesson, standingOf } from "@harness/bff/wire";
import type { ContractTypes, KernelClient, ProposalPage, RolloutStory } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import { codeOf } from "../cause.ts";
import { UsageError } from "../errors.ts";
import { cells, facts, fit, hung, type Look, localTime, table, wrapped } from "../show/look.ts";
import type { FileChange } from "../tui/changes.ts";
import { aboutOf, CAN_GO, expectedOf, idOf, shortChange, stateText, whatOf } from "./about.ts";
import type { Language } from "./language.ts";
import { fileLines, filesOfChange } from "./lines.ts";
import { codeText, reasonText } from "./reasons.ts";
import { type SetAside, setAsideFor, trialText, waitsForTrial } from "./trial.ts";
import { type Words, wordsIn } from "./words.ts";

type System = Pick<KernelClient, "call">;
type Status = ContractTypes["CandidateStatus"];
type Decision = ContractTypes["GateDecision"];

export interface Change {
  readonly proposal: AnyChange;
  readonly story: RolloutStory;
  /** The newest word of the gate. A correction of the person has none, and neither has a damaged record. */
  readonly decision: Decision | null;
  /** What it does to the files of its part. Null: nobody can read that any more. */
  readonly files: readonly FileChange[] | null;
  /** What is set aside for its trial, while it waits for one. Null: nothing, so nobody can try it. Absent: it waits for none. */
  readonly trial?: SetAside | null;
}

const PAGE = 100;
const SHORTEST = 4;
/** More changes than anybody reads through. The older ones are found by their whole ID. */
const MOST = 2_000;

/** The newest first. Nobody knows when a damaged one was made, so it comes behind the others of its page. */
export async function* allChanges(system: System): AsyncGenerator<AnyChange> {
  let [cursor, seen]: [string | null, number] = [null, 0];
  do {
    const page: ProposalPage = await system.call("promotion.candidates", { limit: PAGE, cursor });
    yield* page.items;
    yield* page.unreadable;
    seen += page.items.length + page.unreadable.length;
    cursor = page.next_cursor;
  } while (cursor !== null && seen < MOST);
}

/** Finds a change by its ID, by the beginning of it, or the newest one of `wanted` by `last`. */
export async function findChange(
  system: System,
  typed: string,
  words: Words,
  wanted: readonly Status[] = [],
): Promise<AnyChange> {
  const like: AnyChange[] = [];
  for await (const one of allChanges(system)) {
    const id = idOf(one);
    const isWanted = wanted.length === 0 || wanted.includes(standingOf(one));
    if (id === typed || (typed === "last" && isWanted)) return one;
    const isLike = id.startsWith(typed) || shortChange(id).startsWith(typed);
    if (typed.length >= SHORTEST && isLike) like.push(one);
  }
  const [only, second] = like;
  if (only === undefined) throw new UsageError(words.noChange(oneLine(typed, 60)));
  if (second !== undefined) throw new UsageError(words.manyChanges(typed, like.length));
  return only;
}

/** What the kernel and the files say when somebody has damaged a record or a version, or has taken its files away. */
const NOT_READABLE: ReadonlySet<string> = new Set([
  "ERR_LEDGER_CORRUPT",
  "ERR_ARTIFACT_CORRUPT",
  "ERR_ARTIFACT_PATH",
  "ERR_MANIFEST_MISMATCH",
  "ERR_NOT_FOUND",
  "ERR_LEARN_DRIFT",
  "ENOENT",
]);

/** Null: nobody can read it any more. A person who looks at a damaged change sees the rest of it. */
export async function whatReads<T>(asked: Promise<T>): Promise<T | null> {
  try {
    return await asked;
  } catch (error) {
    if (NOT_READABLE.has(codeOf(error))) return null;
    throw error;
  }
}

export async function changeOf(
  system: System,
  appHome: string,
  proposal: AnyChange,
): Promise<Change> {
  const candidate_id = idOf(proposal);
  const [story, decision, files, aside] = await Promise.all([
    system.call("promotion.rollout", { candidate_id }),
    whatReads(system.call("promotion.decision", { candidate_id })),
    isDamaged(proposal) ? null : whatReads(filesOfChange(system, appHome, proposal)),
    setAsideFor(system, [proposal]),
  ]);
  const trial = waitsForTrial(proposal) ? { trial: aside.get(candidate_id) ?? null } : {};
  return { proposal, story, decision, files, ...trial };
}

/** `aside`: what is set aside for their trials. Whoever knows it says which of them wait for one, and which wait for nothing. */
export function changesText(
  changes: readonly AnyChange[],
  language: Language,
  look: Look,
  aside?: ReadonlyMap<string, SetAside>,
): string {
  const words = wordsIn(language);
  const standing = (one: AnyChange) => {
    if (aside === undefined || !waitsForTrial(one)) return stateText(standingOf(one), words);
    return `· ${aside.has(idOf(one)) ? words.waitsForTrial : words.waitsForNothing}`;
  };
  const rows = changes.map(
    (one) =>
      [
        shortChange(idOf(one)),
        isDamaged(one) ? "" : localTime(one.candidate.created_at),
        standing(one),
        whatOf(one, words),
      ] as const,
  );
  const widest = [0, 1, 2].map((at) => Math.max(0, ...rows.map((row) => cells(row[at] ?? ""))) + 2);
  if (widest.reduce((sum, one) => sum + one) <= look.width) return table(rows, look.width);
  // How a change stands is what the person looks for, so on a small terminal the time gives it its place.
  return rows
    .map(([id, time, state, what]) => {
      const more = fit(time === "" ? what : `${time}  ${what}`, look.width - 4);
      return `${hung(`${id}  ${state}`, look.width)}\n    ${more}`;
    })
    .join("\n");
}

/** One change from its reason to its way back. `isAsked`: the question about it follows, so no other way to answer is named. */
export async function changeText(
  { proposal, story, decision, files, trial }: Change,
  language: Language,
  look: Look,
  isAsked = false,
): Promise<string> {
  const words = wordsIn(language);
  const { reason, way, watched } = story;
  const status = standingOf(proposal);
  const id = shortChange(idOf(proposal));
  const since = isDamaged(proposal) ? "" : `  ${localTime(proposal.candidate.updated_at)}`;
  const expected = isDamaged(proposal) ? [] : expectedOf(proposal, language, words);
  const rows: (readonly [string, string])[] = [
    [words.state, `${stateText(status, words)}${since}`],
    ...(reason === null ? [] : [[words.reason, reasonText(reason, language)] as const]),
    ...aboutOf(proposal, words),
    ...(expected.length === 0 ? [] : [[words.expected, expected.join(", ")] as const]),
    ...(trial === undefined
      ? []
      : [[words.trial, trialText(trial ?? undefined, language, words)] as const]),
    ...(watched.sessions === 0
      ? []
      : [
          [
            words.watched,
            words.watchedText(watched.sessions, watched.different, watched.choices, watched.errors),
          ] as const,
        ]),
  ];
  const isWhole = !story.is_damaged && files !== null;
  return [
    facts(rows, look.width, look.quiet),
    ...(isWhole ? [] : [wrapped(look.warn(`! ${words.damaged}`), look.width)]),
    ...(files === null ? [] : [(await fileLines(files, words, look)).join("\n")]),
    // Without its record nobody knows whether it was tested.
    ...(isWhole ? [checkLines(proposal, decision, language, look).join("\n")] : []),
    ...(way?.look == null ? [] : [triedText(way.look, language, look)]),
    ...(status === "awaiting_approval" && isWhole && !isAsked
      ? [look.quiet(words.sayYes(id))]
      : []),
    ...(trial != null && !isAsked ? [look.quiet(words.sayProve(id))] : []),
    ...(CAN_GO.includes(status) && !isAsked ? [look.quiet(words.sayUndo(id))] : []),
  ].join("\n\n");
}

/** How it was tested, one line for each check. */
export function checkLines(
  proposal: AnyChange,
  decision: Decision | null,
  language: Language,
  look: Look,
): string[] {
  const words = wordsIn(language);
  if (decision === null)
    return wrapped(isLesson(proposal) ? words.lesson : words.notChecked, look.width)
      .split("\n")
      .map(look.quiet);
  const lines = decision.checks
    .filter(({ state }) => state !== "not_needed")
    .map(({ check, state, code, text }) => {
      if (state === "passed") return `${look.good("✓")} ${words.checks[check] ?? check}`;
      const why = language === "en" ? text : (codeText(code, language) ?? text);
      const sign = state === "failed" ? look.bad("✗") : look.warn("?");
      return `${sign} ${hung(why, look.width)}`;
    });
  return [look.strong(words.checked), ...lines];
}

/** The numbers of the conversations with and without it. */
function triedText(
  seen: NonNullable<NonNullable<RolloutStory["way"]>["look"]>,
  language: Language,
  look: Look,
): string {
  const words = wordsIn(language);
  const { old, new: fresh, safety, triggers } = seen;
  const lines = [
    words.arms(words.unsolved, `${fresh.unsolved}`, `${old.unsolved}`),
    words.arms(words.refused, `${fresh.refused}`, `${old.refused}`),
    words.arms(words.errors, `${fresh.with_more_errors}`, `${old.with_more_errors}`),
    words.arms(words.dearer, `${fresh.dearer}`, `${old.dearer}`),
  ].map((line) => `· ${line}`);
  const against = [...safety, ...triggers.map(({ code }) => code)].map(
    (code) => `${look.bad("✗")} ${codeText(code, language) ?? code}`,
  );
  const title = `${words.tried}: ${words.triedText(fresh.sessions, old.sessions)}`;
  return [look.strong(title), ...lines, ...against].join("\n");
}
