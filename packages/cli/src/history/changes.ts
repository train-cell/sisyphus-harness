/** The changes that the harness has made in itself, as a person asks about them (plan §4 rule 6, §10.1, Appendix J4). */
import type { ContractTypes, KernelClient, Proposal, RolloutStory } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import { UsageError } from "../errors.ts";
import { fit, type Look, localTime, table, wrapped } from "../show/look.ts";
import type { FileChange } from "../tui/changes.ts";
import type { Language } from "./language.ts";
import { fileLines, filesOfChange } from "./lines.ts";
import { codeText, reasonText } from "./reasons.ts";
import { type Words, wordsIn } from "./words.ts";

type System = Pick<KernelClient, "call">;
type Status = ContractTypes["CandidateStatus"];
type Decision = ContractTypes["GateDecision"];

export interface Change {
  readonly proposal: Proposal;
  readonly story: RolloutStory;
  /** The newest word of the gate. A correction of the person has none. */
  readonly decision: Decision | null;
  /** What it does to the files of its part. */
  readonly files: readonly FileChange[];
}

const PAGE = 100;
const SHORTEST = 4;
/** More changes than anybody reads through. The older ones are found by their whole ID. */
const MOST = 2_000;
const LESSON = "lesson-";

/** The newest first. */
export async function* allChanges(system: System): AsyncGenerator<Proposal> {
  let [cursor, seen]: [string | null, number] = [null, 0];
  do {
    const page: { items: Proposal[]; next_cursor: string | null } = await system.call(
      "promotion.candidates",
      { limit: PAGE, cursor },
    );
    yield* page.items;
    seen += page.items.length;
    cursor = page.next_cursor;
  } while (cursor !== null && seen < MOST);
}

/** As a person types it: without the word that every ID of the engine begins with. */
export const shortChange = (id: string): string =>
  id.replace(/^cand-(?=[0-9a-f]{32}$)/, "").slice(0, 16);

/** Finds a change by its ID, by the beginning of it, or the newest one of `wanted` by `last`. */
export async function findChange(
  system: System,
  typed: string,
  words: Words,
  wanted: readonly Status[] = [],
): Promise<Proposal> {
  const like: Proposal[] = [];
  for await (const one of allChanges(system)) {
    const { candidate_id: id } = one.candidate;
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

export async function changeOf(
  system: System,
  appHome: string,
  proposal: Proposal,
): Promise<Change> {
  const { candidate_id } = proposal.candidate;
  const [story, decision, files] = await Promise.all([
    system.call("promotion.rollout", { candidate_id }),
    system.call("promotion.decision", { candidate_id }),
    filesOfChange(system, appHome, proposal),
  ]);
  return { proposal, story, decision, files };
}

export const isLesson = ({ candidate }: Proposal): boolean =>
  candidate.cluster_id.startsWith(LESSON);

/** Where a change stands for a person. No gate looks at a correction, so it waits for the yes from the beginning. */
export const standingOf = (one: Proposal): Status => {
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
export const whatOf = ({ contract }: Proposal): string => oneLine(contract.change, 400);

export const whyOf = ({ contract }: Proposal): string => oneLine(contract.weakness, 400);

export function changesText(changes: readonly Proposal[], language: Language, look: Look): string {
  const words = wordsIn(language);
  const rows = changes.map((one) => [
    shortChange(one.candidate.candidate_id),
    localTime(one.candidate.created_at),
    stateText(standingOf(one), words),
    whatOf(one),
  ]);
  return table(rows, look.width);
}

export const partName = (
  { candidate: { artifact_id, artifact_type } }: Proposal,
  words: Words,
): string => `${words.kinds[artifact_type] ?? artifact_type.replaceAll("_", " ")}, ${artifact_id}`;

/** One change from its reason to its way back. */
export async function changeText(
  { proposal, story, decision, files }: Change,
  language: Language,
  look: Look,
): Promise<string> {
  const words = wordsIn(language);
  const { candidate, contract, economics } = proposal;
  const { reason, way, watched } = story;
  const status = standingOf(proposal);
  const id = shortChange(candidate.candidate_id);
  const saving = economics.expected_saving_30d_tokens;
  const expected = [
    ...(contract.expected_fixes.length > 0 ? [words.fixes(contract.expected_fixes.length)] : []),
    ...(saving === null || saving === undefined || saving <= 0
      ? []
      : [words.saves(saving.toLocaleString(language === "el" ? "el-GR" : "en-US"))]),
  ];
  const rows: (readonly [string, string])[] = [
    [words.state, `${stateText(status, words)}  ${localTime(candidate.updated_at)}`],
    ...(reason === null ? [] : [[words.reason, reasonText(reason, language)] as const]),
    [words.what, whatOf(proposal)],
    [words.why, whyOf(proposal)],
    [words.part, partName(proposal, words)],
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
  return [
    fact(rows, look),
    (await fileLines(files, words, look)).join("\n"),
    checkLines(proposal, decision, language, look).join("\n"),
    ...(way?.look == null ? [] : [triedText(way.look, language, look)]),
    ...(status === "awaiting_approval" ? [look.quiet(words.sayYes(id))] : []),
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

/** A name and what is said about it, in lines that end before the edge. */
function fact(rows: readonly (readonly [string, string])[], look: Look): string {
  const widest = Math.max(...rows.map(([name]) => name.length)) + 2;
  return rows
    .map(([name, text]) => {
      const [first = "", ...more] = wrapped(text, look.width - widest).split("\n");
      return [
        look.quiet(name.padEnd(widest)) + first,
        ...more.map((line) => " ".repeat(widest) + line),
      ].join("\n");
    })
    .join("\n");
}

/** How it was tested, one line for each check. */
export function checkLines(
  proposal: Proposal,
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
      return `${sign} ${fit(oneLine(why, 400), look.width - 2)}`;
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
