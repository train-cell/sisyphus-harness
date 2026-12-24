/** One part of a task, as the board has it (plan §8.3: owner, scope and definition of done). */
import { OrchestratorError } from "../errors.ts";
import type { ExternalName } from "../external/workers.ts";
import { bytesOf } from "../text.ts";
import { sharedPlace } from "./scope.ts";

export interface Card {
  readonly id: string;
  /** One line for people. */
  readonly title: string;
  readonly goal: string;
  /** The places that it may change. Empty for a part that changes nothing. */
  readonly scope: readonly string[];
  /** The definition of done: commands that have to pass. */
  readonly done: readonly string[];
  /** Parts whose work has to be accepted first, because this one builds on it. */
  readonly after: readonly string[];
  /** Parts that may change the same places. This one begins when they have ended, however they did. */
  readonly behind: readonly string[];
  /** The program of somebody else that does it. Only a person can name one, and without a name one of our own agents does the part. */
  readonly by?: ExternalName;
}

export type NewCard = Omit<Card, "behind">;

export const MOST_CARDS = 64;
/** The part in which one agent does by itself what the others have not done. */
export const REST = "rest";
/** Bytes of a part in the record, which takes no line of more than 64 KiB. */
const MOST_BYTES = 48_000;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;

/**
 * The parts in an order in which they can be done, each one behind the earlier ones that share a place with it. Refused are parts that nobody
 * could ever begin.
 */
export function inOrder(given: readonly NewCard[]): readonly Card[] {
  if (given.length > MOST_CARDS)
    throw refused(`a task has at most ${MOST_CARDS} parts, and here are ${given.length}`);
  const byId = new Map(given.map((card) => [card.id, card]));
  // Each part gets a folder and a branch with its name, and a disk may not tell `A` from `a`.
  const names = new Set(given.map(({ id }) => id.toLowerCase()));
  if (names.size !== given.length) throw refused("two parts have the same name");
  if (names.has(REST)) throw refused(`${REST} is the name of what is left at the end`);
  const odd = given.find(({ id }) => !NAME.test(id));
  if (odd !== undefined)
    throw refused(
      `${JSON.stringify(odd.id)} is no name of a part. It has up to 40 Latin letters, digits, - and _, and begins with a letter or a digit`,
    );
  const long = given.find((card) => bytesOf(card) > MOST_BYTES);
  if (long !== undefined)
    throw refused(
      `the words of the part ${long.id} are too long for the record. Put them into a file of the project and name that`,
    );
  for (const { id, after } of given) {
    const unknown = after.find((other) => !byId.has(other) || other === id);
    if (unknown !== undefined)
      throw refused(
        `${id} waits for ${unknown === id ? "itself" : `${unknown}, and there is no such part`}`,
      );
  }
  const placed: Card[] = [];
  const left = [...given];
  while (left.length > 0) {
    const at = left.findIndex(({ after }) =>
      after.every((other) => placed.some(({ id }) => id === other)),
    );
    const [next] = at === -1 ? [] : left.splice(at, 1);
    if (next === undefined)
      throw refused(`${left.map(({ id }) => id).join(", ")} wait for each other`);
    placed.push({ ...next, behind: behindOf(next, placed) });
  }
  return placed;
}

/** The earlier parts that share a place with this one and that it does not wait for anyway. */
export function behindOf(card: NewCard, earlier: readonly Card[]): readonly string[] {
  const waits = new Set<string>();
  const add = (id: string) => {
    if (waits.has(id)) return;
    waits.add(id);
    for (const other of earlier.find((one) => one.id === id)?.after ?? []) add(other);
  };
  card.after.forEach(add);
  return earlier
    .filter(({ id, scope }) => !waits.has(id) && sharedPlace(card.scope, scope) !== null)
    .map(({ id }) => id);
}

const refused = (why: string) => new OrchestratorError("ERR_PARTS", why);
