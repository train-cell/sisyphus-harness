/**
 * Taking a change of the harness back (plan §10.4): one question, after everything that it takes along was shown. It asks no switch and no
 * model. A file that a person has edited since is never written over.
 */
import { randomUUID } from "node:crypto";
import type { KernelClient, RolloutStory } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import { codeOf } from "../cause.ts";
import { UsageError } from "../errors.ts";
import { fit, type Look } from "../show/look.ts";
import { type AnyChange, allChanges, CAN_GO, idOf, shortChange, whatOf } from "./changes.ts";
import type { Words } from "./words.ts";

type Owner = Pick<KernelClient, "call">;

/** What the store says about files that are not as it has written them. */
export const EDITED = "ERR_HUMAN_DRIFT_DETECTED";
/** The code that the record keeps when the person gives no reason. */
export const OWNER_UNDO = "OWNER_UNDO";

export interface Undo {
  readonly change: AnyChange;
  /** Later changes of the same part, the newest first. They stand on this one. */
  readonly later: readonly AnyChange[];
  readonly story: RolloutStory;
}

export async function undoOf(owner: Owner, change: AnyChange, words: Words): Promise<Undo> {
  const candidate_id = idOf(change);
  const story = await owner.call("promotion.rollout", { candidate_id });
  if (!CAN_GO.includes(story.status))
    throw new UsageError(words.isOver(words.states[story.status]));
  const left = new Set(story.later);
  const later: AnyChange[] = [];
  if (left.size > 0)
    for await (const one of allChanges(owner)) {
      if (left.delete(idOf(one))) later.push(one);
      if (left.size === 0) break;
    }
  return { change, later, story };
}

/** What the person sees before the question. */
export function undoText({ change, later }: Undo, words: Words, look: Look): string {
  return [
    fit(words.goesBack(whatOf(change, words)), look.width),
    ...laterLines(later, words, (line) => fit(line, look.width - 2)),
  ].join("\n");
}

/** The changes that go with it, one in each line. */
export const laterLines = (
  later: Undo["later"],
  words: Words,
  fitted = (line: string): string => line,
): string[] =>
  later.length === 0
    ? []
    : [
        words.withLater,
        ...later.map((one) => `  ${fitted(`${shortChange(idOf(one))}: ${whatOf(one, words)}`)}`),
      ];

export type Undone = { readonly story: RolloutStory; readonly isEdited: boolean };

export async function takeBack(
  owner: Owner,
  { change, later, story }: Undo,
  reason: string | undefined,
  words: Words,
): Promise<Undone> {
  const candidate_id = idOf(change);
  // The person has agreed to what was shown. What has come into use since the question was not in it.
  const now = await owner.call("promotion.rollout", { candidate_id });
  if (now.later.some((id) => !story.later.includes(id))) throw new UsageError(words.moreLater);
  try {
    const wish = {
      ...{ command_id: randomUUID(), candidate_id },
      reason: reason === undefined ? OWNER_UNDO : oneLine(reason, 400),
      with_later: later.length > 0,
    };
    return { story: await owner.call("promotion.roll_back", wish), isEdited: false };
  } catch (error) {
    if (codeOf(error) !== EDITED) throw error;
    return { story, isEdited: true };
  }
}
