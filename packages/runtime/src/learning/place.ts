/**
 * Finds where a lesson belongs. Changing what is there comes before making something new (plan §9.2), and the reason is a
 * part of the answer. Files of the person, such as `AGENTS.md`, are read and never changed.
 */

import { names } from "./judge.ts";
import { isLineOf, type KeptLesson } from "./kept.ts";
import { type Claim, claimOfText, relationOf } from "./rule.ts";
import {
  type OwnFile,
  type Shelf,
  type Shelved,
  SKILL_FILE,
  SKILL_PREFIX,
  type Version,
} from "./shelf.ts";

export type PlaceReason =
  /** What is there says the opposite, so that line is replaced. */
  | "says_the_opposite"
  | "same_subject"
  /** The skill for this kind of request speaks of the same thing. */
  | "same_kind_of_work"
  | "nothing_fits";

export type Decision =
  /** Nothing to write: it is there, it waits, or a file of the person has the word. */
  | {
      readonly kind: "stop";
      readonly reason:
        | "already_known"
        | "already_waiting"
        | "your_file_says_it"
        | "your_file_says_the_opposite";
      /** The artifact, or the file with its line. */
      readonly where: string;
      /** Of the version that waits already. The person says yes to exactly this one. */
      readonly digest?: string | null;
    }
  | {
      readonly kind: "update";
      readonly reason: Exclude<PlaceReason, "nothing_fits">;
      readonly target: Shelved;
      /** The lessons whose lines go away. */
      readonly replaces: readonly KeptLesson[];
      readonly beside?: string;
    }
  | {
      readonly kind: "create";
      readonly reason: "nothing_fits";
      /** A line of the person that speaks of the same thing, and says neither this nor the opposite. It stays as it is. */
      readonly beside?: string;
    };

export interface Search {
  readonly claim: Claim;
  readonly project_id: string;
  readonly request: string;
  readonly ownFiles: readonly OwnFile[];
}

export async function placeFor(search: Search, shelf: Shelf): Promise<Decision> {
  const { claim, project_id, ownFiles } = search;
  const all = await shelf.learned();
  const called = await shelf.skillFor(search.request);
  const fits = called === "project" || (called && isOfAnother(called, project_id)) ? null : called;
  // What the person has written over by hand is theirs. It is read like a file of their own, and never changed.
  const isRead = ({ lessons }: Version) => lessons.some((one) => one.project_id === project_id);
  const here = all.filter((item) => isRead(newestOf(item)));
  const theirs = [...here, ...(fits === null ? [] : [fits])].flatMap(({ edited }) => edited ?? []);
  const read = [...ownFiles, ...theirs.map((file) => ofProject(file, project_id))];
  const own = inOwnFiles(claim, read);
  if (own !== null) return own;
  const learned = all.filter(({ edited }) => edited === undefined);
  const skill = fits?.edited === undefined ? fits : null;
  const decision = placeIn(search, learned, skill);
  if (decision.kind === "stop") return decision;
  const beside = lineAbout(claim, read);
  return beside === null ? decision : { ...decision, beside };
}

/** Where it belongs in what the harness has learned, and in the skill of the harness for this kind of request. */
function placeIn(
  { claim, project_id }: Search,
  learned: readonly Shelved[],
  skill: Shelved | null,
): Decision {
  const shelved = [...learned];
  if (skill !== null && !learned.some((item) => isSame(item, skill))) shelved.push(skill);
  // Rules of another project say nothing here, and nobody is told of them.
  const near = shelved.flatMap((item) =>
    newestOf(item)
      .lessons.filter((lesson) => lesson.project_id === project_id)
      .map((lesson) => ({ item, lesson, relation: relationOf(claim, lesson.claim) })),
  );
  // When a newer text that waits takes it back, the lesson is needed again: the last word of the person counts.
  const isTakenBack = (item: Shelved) =>
    near.some((other) => other.item === item && other.relation === "opposite");
  const known = shelved.find((item) => says(item.live, claim, project_id) && !isTakenBack(item));
  if (known !== undefined) {
    const where = newestOf(known).artifact_id;
    return { kind: "stop", reason: "already_known", where };
  }
  const same = near.find(({ relation }) => relation === "same");
  if (same !== undefined) {
    const { artifact_id, sha256 } = newestOf(same.item);
    return { kind: "stop", reason: "already_waiting", where: artifact_id, digest: sha256 };
  }
  const opposite = near.find(({ relation }) => relation === "opposite");
  if (opposite !== undefined) {
    const target = opposite.item;
    const replaces = near
      .filter(({ item, relation }) => item === target && relation === "opposite")
      .map(({ lesson }) => lesson);
    return { kind: "update", reason: "says_the_opposite", target, replaces };
  }
  const close = near.find(({ relation }) => relation === "same_subject");
  if (close !== undefined) {
    const target = close.item;
    const replaces = near
      .filter(({ item, lesson }) => item === target && covers(claim, lesson.claim))
      .map(({ lesson }) => lesson);
    return { kind: "update", reason: "same_subject", target, replaces };
  }
  if (skill !== null && speaksOf(newestOf(skill), claim)) {
    return { kind: "update", reason: "same_kind_of_work", target: skill, replaces: [] };
  }
  return { kind: "create", reason: "nothing_fits" };
}

export function newestOf({ live, waiting }: Shelved): Version {
  return (waiting ?? live) as Version;
}

/** A skill that was made of a hard task in another project. It is no skill for this one. */
const isOfAnother = (item: Shelved, project_id: string): boolean => {
  const { artifact_id, lessons } = newestOf(item);
  const isMine = lessons.some((lesson) => lesson.project_id === project_id);
  return artifact_id.startsWith(SKILL_PREFIX) && !isMine;
};

const says = (version: Version | null, claim: Claim, project_id: string): boolean =>
  version?.lessons.some(
    (lesson) => lesson.project_id === project_id && relationOf(claim, lesson.claim) === "same",
  ) === true;

const isSame = (one: Shelved, two: Shelved): boolean =>
  newestOf(one).artifact_id === newestOf(two).artifact_id;

const MAX_LINES = 2_000;
const MAX_LINE = 400;

/** A line for another project stays empty, so that each line keeps its number. */
const ofProject = ({ path, text }: OwnFile, project_id: string): OwnFile => ({
  path,
  text: text
    .split("\n")
    .map((line) => (isLineOf(line, project_id) ? line : ""))
    .join("\n"),
});

function* linesIn(files: readonly OwnFile[]): Generator<{ line: string; where: string }> {
  for (const { path, text } of files)
    for (const [at, line] of text.split("\n").slice(0, MAX_LINES).entries())
      if (line.length <= MAX_LINE) yield { line, where: `${path}:${at + 1}` };
}

function inOwnFiles(claim: Claim, files: readonly OwnFile[]): Decision | null {
  let same: string | null = null;
  for (const { line, where } of linesIn(files)) {
    const relation = relationOf(claim, claimOfText(line));
    if (relation === "opposite") {
      return { kind: "stop", reason: "your_file_says_the_opposite", where };
    }
    if (relation === "same") same ??= where;
  }
  return same === null ? null : { kind: "stop", reason: "your_file_says_it", where: same };
}

/** The first line of the person about the same thing, so that they hear of it before their yes. */
function lineAbout(claim: Claim, files: readonly OwnFile[]): string | null {
  for (const { line, where } of linesIn(files)) {
    if (relationOf(claim, claimOfText(line)) === "same_subject") return where;
    if (everyName(claim).some((name) => names(line, name))) return where;
  }
  return null;
}

const everyName = (claim: Claim): string[] => [
  ...claim.uses,
  ...claim.avoids,
  ...claim.leaves,
  ...claim.only,
];

/** The new rule says all that the old one says, and more: `use A, not B` after `not B`. */
function covers(mine: Claim, other: Claim): boolean {
  if (mine.when !== other.when || mine.language !== other.language) return false;
  if (mine.limits.join() !== other.limits.join()) return false;
  return (["uses", "avoids", "leaves", "only"] as const).every((part) =>
    other[part].every((name) => mine[part].includes(name)),
  );
}

function speaksOf(version: Version, claim: Claim): boolean {
  const text = version.files.get(SKILL_FILE)?.toString("utf8") ?? "";
  return everyName(claim).some((name) => names(text, name));
}
