/**
 * What a version of a plugin that lies in a place has to do with the one that is in use (plan §12). Nothing is ever taken by itself: other
 * rights, another owner, an older version, other files under the same number and a version that was withdrawn each need a new decision of the
 * person, who is shown what is different.
 */
import type { OrganManifest } from "../plugin.ts";
import type { Withdrawn } from "./index-file.ts";

/** One right with one place that it is for. */
export interface Grant {
  readonly permission: string;
  readonly scope: string;
}

/** What is not the same in two versions of a plugin, as far as a person has said yes to it. */
export interface Differs {
  readonly more: readonly Grant[];
  readonly gone: readonly Grant[];
  /** Its owner, its kind or its ring: then it is another plugin with the same name. */
  readonly others: readonly ("owner" | "kind" | "ring")[];
}

export function differs(old: OrganManifest, fresh: OrganManifest): Differs {
  const [had, has] = [grantsOf(old), grantsOf(fresh)];
  const without = (some: readonly Grant[], others: readonly Grant[]) =>
    some.filter(
      (one) => !others.some((o) => o.permission === one.permission && o.scope === one.scope),
    );
  return {
    more: without(has, had),
    gone: without(had, has),
    others: (["owner", "kind", "ring"] as const).filter((name) => old[name] !== fresh[name]),
  };
}

export const grantsOf = ({ permissions }: OrganManifest): readonly Grant[] =>
  permissions.flatMap(({ permission, scopes }) => scopes.map((scope) => ({ permission, scope })));

/** A plugin in use: what the person has said yes to, and the pin that they saw then. */
export interface InUse {
  readonly manifest: OrganManifest;
  /** Null when nobody has written it down. */
  readonly pin: string | null;
}

/** The numbers of the two versions: `other_files` have the same number and are not the same plugin. */
export type Step = "same" | "newer" | "older" | "other_files";

export interface News {
  readonly step: Step;
  readonly differs: Differs;
}

export function newsOf(inUse: InUse, there: InUse): News {
  const order = compareVersions(there.manifest.version, inUse.manifest.version);
  const isSame = inUse.pin !== null && inUse.pin === there.pin;
  return {
    step: isSame ? "same" : order > 0 ? "newer" : order < 0 ? "older" : "other_files",
    differs: differs(inUse.manifest, there.manifest),
  };
}

/** The note of the hub that takes this version back, or null. A note without a version and a pin is about every version. */
export const withdrawalOf = (
  notes: readonly Withdrawn[],
  { manifest: { organ_id, version }, pin }: InUse,
): Withdrawn | null => noteAbout(notes, organ_id, version, pin);

/** The same for a skill or a profile (`version` null), with the digest of its files as the pin. */
export const noteAbout = (
  notes: readonly Withdrawn[],
  id: string,
  version: string | null,
  pin: string | null,
): Withdrawn | null =>
  notes.find(
    (note) =>
      note.id === id &&
      ((note.version === null && note.pin === null) ||
        (note.version !== null && note.version === version) ||
        (note.pin !== null && note.pin === pin)),
  ) ?? null;

/** Greater than 0 when `a` comes after `b`. A version with a word after its numbers comes before the one without. */
export function compareVersions(a: string, b: string): number {
  const [left, right] = [partsOf(a), partsOf(b)];
  for (const at of [0, 1, 2]) {
    const order = compareNumbers(left.numbers[at] ?? "0", right.numbers[at] ?? "0");
    if (order !== 0) return order;
  }
  if (left.word === right.word) return 0;
  if (left.word === null || right.word === null) return left.word === null ? 1 : -1;
  return compareWords(left.word.split("."), right.word.split("."));
}

function partsOf(version: string): { numbers: string[]; word: string | null } {
  const at = version.indexOf("-");
  return at === -1
    ? { numbers: version.split("."), word: null }
    : { numbers: version.slice(0, at).split("."), word: version.slice(at + 1) };
}

/** Numbers of any length: without zeros in front the longer one is greater. */
function compareNumbers(one: string, other: string): number {
  const [a, b] = [one, other].map((number) => number.replace(/^0+(?=\d)/, "")) as [string, string];
  return a.length !== b.length ? a.length - b.length : a < b ? -1 : a > b ? 1 : 0;
}

function compareWords(a: readonly string[], b: readonly string[]): number {
  for (let at = 0; at < Math.min(a.length, b.length); at++) {
    const [left, right] = [a[at] ?? "", b[at] ?? ""];
    if (left === right) continue;
    const [isLeft, isRight] = [/^\d+$/.test(left), /^\d+$/.test(right)];
    if (isLeft && isRight) return compareNumbers(left, right);
    if (isLeft !== isRight) return isLeft ? -1 : 1;
    return left < right ? -1 : 1;
  }
  return a.length - b.length;
}
