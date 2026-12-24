/** The changes that the harness has made in itself, as a person asks about them (plan §4 rule 6, §10.1, Appendix J4). */
import type {
  ContractTypes,
  KernelClient,
  Proposal,
  ProposalPage,
  RolloutStory,
  UnreadableProposal,
} from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import { codeOf } from "../cause.ts";
import { UsageError } from "../errors.ts";
import { cells, facts, fit, hung, type Look, localTime, table, wrapped } from "../show/look.ts";
import type { FileChange } from "../tui/changes.ts";
import type { Language } from "./language.ts";
import { fileLines, filesOfChange } from "./lines.ts";
import { codeText, reasonText } from "./reasons.ts";
import { type Words, wordsIn } from "./words.ts";

type System = Pick<KernelClient, "call">;
type Status = ContractTypes["CandidateStatus"];
type Decision = ContractTypes["GateDecision"];

/** A change of which only the names and the state read. It goes on nowhere, and the person can take it back like every other one. */
export type AnyChange = Proposal | UnreadableProposal;

export interface Change {
  readonly proposal: AnyChange;
  readonly story: RolloutStory;
  /** The newest word of the gate. A correction of the person has none, and neither has a damaged record. */
  readonly decision: Decision | null;
  /** What it does to the files of its part. Null: nobody can read that any more. */
  readonly files: readonly FileChange[] | null;
}

const PAGE = 100;
const SHORTEST = 4;
/** More changes than anybody reads through. The older ones are found by their whole ID. */
const MOST = 2_000;
const LESSON = "lesson-";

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

export const isDamaged = (one: AnyChange): one is UnreadableProposal => "problem" in one;

export const idOf = (one: AnyChange): string =>
  isDamaged(one) ? one.candidate_id : one.candidate.candidate_id;

/** As a person types it: without the word that every ID of the engine begins with. */
export const shortChange = (id: string): string =>
  id.replace(/^cand-(?=[0-9a-f]{32}$)/, "").slice(0, 16);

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

/** A person who looks at a damaged change sees the rest of it. */
async function whatReads<T>(asked: Promise<T>): Promise<T | null> {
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
  const [story, decision, files] = await Promise.all([
    system.call("promotion.rollout", { candidate_id }),
    whatReads(system.call("promotion.decision", { candidate_id })),
    isDamaged(proposal) ? null : whatReads(filesOfChange(system, appHome, proposal)),
  ]);
  return { proposal, story, decision, files };
}

/** A person reads lines in words and decides. Everything else goes through the gate, whatever its case is called, as the kernel has it. */
export const isLesson = (one: AnyChange): boolean =>
  !isDamaged(one) &&
  one.candidate.cluster_id.startsWith(LESSON) &&
  one.candidate.artifact_type === "prompt_module" &&
  one.candidate.trust_ring === "ring_2a";

/** Where a change stands for a person. No gate looks at a correction, so it waits for the yes from the beginning. */
export const standingOf = (one: AnyChange): Status => {
  if (isDamaged(one)) return one.status as Status;
  const { status } = one.candidate;
  const isWaiting = isLesson(one) && (status === "staged" || status === "evaluating");
  return isWaiting ? "awaiting_approval" : status;
};

const SIGNS: Readonly<Record<Status, string>> = {
  staged: "·",
  evaluating: "·",
  awaiting_approval: "?",
  approved: "·",
  shadow: "·",
  canary: "·",
  promoted: "✓",
  rejected: "✗",
  undecided: "-",
  rolled_back: "-",
};
export const stateText = (status: Status, words: Words): string =>
  `${SIGNS[status]} ${words.states[status]}`;

/** What a change does, in the words of whoever proposed it, without line breaks and hidden signs. */
export const whatOf = (one: AnyChange, words: Words): string =>
  isDamaged(one) ? words.damagedOf(one.artifact_id) : oneLine(one.contract.change, 400);

export function changesText(changes: readonly AnyChange[], language: Language, look: Look): string {
  const words = wordsIn(language);
  const rows = changes.map(
    (one) =>
      [
        shortChange(idOf(one)),
        isDamaged(one) ? "" : localTime(one.candidate.created_at),
        stateText(standingOf(one), words),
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

function partName(one: AnyChange, words: Words): string {
  if (isDamaged(one)) return one.artifact_id;
  const { artifact_id, artifact_type } = one.candidate;
  return `${words.kinds[artifact_type] ?? artifact_type.replaceAll("_", " ")}, ${artifact_id}`;
}

/** What a change does, for which reason and to which part. A damaged one tells only its part. */
export const aboutOf = (one: AnyChange, words: Words): (readonly [string, string])[] => [
  [words.what, whatOf(one, words)],
  ...(isDamaged(one) ? [] : [[words.why, oneLine(one.contract.weakness, 400)] as const]),
  [words.part, partName(one, words)],
];

/** What it is expected to bring. */
function expectedOf(one: Proposal, language: Language, words: Words): string[] {
  const { contract, economics } = one;
  const saving = economics.expected_saving_30d_tokens;
  return [
    ...(contract.expected_fixes.length > 0 ? [words.fixes(contract.expected_fixes.length)] : []),
    ...(saving === null || saving === undefined || saving <= 0
      ? []
      : [words.saves(saving.toLocaleString(language === "el" ? "el-GR" : "en-US"))]),
  ];
}

/** One change from its reason to its way back. */
export async function changeText(
  { proposal, story, decision, files }: Change,
  language: Language,
  look: Look,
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
    ...(status === "awaiting_approval" && isWhole ? [look.quiet(words.sayYes(id))] : []),
    ...(CAN_GO.includes(status) ? [look.quiet(words.sayUndo(id))] : []),
  ].join("\n\n");
}

/** What a person can take back. */
export const CAN_GO: readonly Status[] = [
  "staged",
  "evaluating",
  "awaiting_approval",
  "approved",
  "shadow",
  "canary",
  "promoted",
];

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
