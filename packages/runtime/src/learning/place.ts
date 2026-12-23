/**
 * Finds where a lesson belongs. Changing what is there comes before making something new (plan §9.2), and the reason is a
 * part of the answer. Files of the person, such as `AGENTS.md`, are read and never changed.
 */

import { names } from "./judge.ts";
import type { KeptLesson } from "./kept.ts";
import { type Claim, claimOfText, relationOf } from "./rule.ts";
import { type Shelf, type Shelved, SKILL_FILE, type Version } from "./shelf.ts";

/** A file of the person with rules for the AI. */
export interface OwnFile {
  readonly path: string;
  readonly text: string;
}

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
    }
  | {
      readonly kind: "update";
      readonly reason: Exclude<PlaceReason, "nothing_fits">;
      readonly target: Shelved;
      /** The lesson whose line goes away. */
      readonly replaces: KeptLesson | null;
    }
  | { readonly kind: "create"; readonly reason: "nothing_fits" };

export interface Search {
  readonly claim: Claim;
  readonly project_id: string;
  readonly request: string;
  readonly ownFiles: readonly OwnFile[];
}

export async function placeFor(search: Search, shelf: Shelf): Promise<Decision> {
  const { claim, project_id, request } = search;
  const own = inOwnFiles(search);
  if (own !== null) return own;
  const learned = await shelf.learned();
  const skill = await shelf.skillFor(request);
  const shelved = [...learned];
  if (skill !== null && skill !== "project" && !learned.some((item) => isSame(item, skill))) {
    shelved.push(skill);
  }
  // Rules of another project say nothing here, and nobody is told of them.
  const near = shelved.flatMap((item) =>
    newestOf(item)
      .lessons.filter((lesson) => lesson.project_id === project_id)
      .map((lesson) => ({ item, lesson, relation: relationOf(claim, lesson.claim) })),
  );
  const known = shelved.find(({ live }) => says(live, claim, project_id));
  if (known !== undefined) {
    const where = newestOf(known).artifact_id;
    return { kind: "stop", reason: "already_known", where };
  }
  const same = near.find(({ relation }) => relation === "same");
  if (same !== undefined) {
    return { kind: "stop", reason: "already_waiting", where: newestOf(same.item).artifact_id };
  }
  const opposite = near.find(({ relation }) => relation === "opposite");
  if (opposite !== undefined) {
    const { item: target, lesson: replaces } = opposite;
    return { kind: "update", reason: "says_the_opposite", target, replaces };
  }
  const close = near.find(({ relation }) => relation === "same_subject");
  if (close !== undefined) {
    const isCovered = covers(claim, close.lesson.claim);
    const replaces = isCovered ? close.lesson : null;
    return { kind: "update", reason: "same_subject", target: close.item, replaces };
  }
  if (skill !== null && skill !== "project" && speaksOf(newestOf(skill), claim)) {
    return { kind: "update", reason: "same_kind_of_work", target: skill, replaces: null };
  }
  return { kind: "create", reason: "nothing_fits" };
}

export function newestOf({ live, waiting }: Shelved): Version {
  return (waiting ?? live) as Version;
}

const says = (version: Version | null, claim: Claim, project_id: string): boolean =>
  version?.lessons.some(
    (lesson) => lesson.project_id === project_id && relationOf(claim, lesson.claim) === "same",
  ) === true;

const isSame = (one: Shelved, two: Shelved): boolean =>
  newestOf(one).artifact_id === newestOf(two).artifact_id;

const MAX_LINES = 2_000;
const MAX_LINE = 400;

function inOwnFiles({ claim, ownFiles }: Search): Decision | null {
  let same: string | null = null;
  for (const { path, text } of ownFiles) {
    for (const [at, line] of text.split("\n").slice(0, MAX_LINES).entries()) {
      if (line.length > MAX_LINE) continue;
      const relation = relationOf(claim, claimOfText(line));
      const where = `${path}:${at + 1}`;
      if (relation === "opposite") {
        return { kind: "stop", reason: "your_file_says_the_opposite", where };
      }
      if (relation === "same") same ??= where;
    }
  }
  return same === null ? null : { kind: "stop", reason: "your_file_says_it", where: same };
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
