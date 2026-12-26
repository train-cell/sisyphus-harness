/**
 * Taking a change of the harness back (plan §10.4): one question, after everything that it takes along was shown. It asks no switch and no
 * model. A file that a person has edited since is written over only when they have asked for that, and a copy of it stays.
 */

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { AnyChange } from "@harness/bff/wire";
import type { KernelClient, RolloutStory } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import { codeOf } from "../cause.ts";
import { UsageError } from "../errors.ts";
import { fit, type Look } from "../show/look.ts";
import { CAN_GO, idOf, shortChange, whatOf } from "./about.ts";
import { allChanges } from "./changes.ts";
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
  /** The files that a person has edited and lets go now, by their digest, and null when they have deleted them. */
  readonly edited?: string | null;
}

export async function undoOf(
  owner: Owner,
  change: AnyChange,
  words: Words,
  letsEditsGo = false,
): Promise<Undo> {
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
  // Only what is in use has files that somebody can have edited.
  if (!letsEditsGo || story.status !== "promoted") return { change, later, story };
  const { drifted, live } = await owner.call("store.check_drift", {
    artifact_id: story.artifact_id,
  });
  return { change, later, story, ...(drifted ? { edited: live } : {}) };
}

/** Where the copy of the edited files is after the change was taken back. */
export const copyOf = (appHome: string, { story, edited }: Undo): string | null =>
  typeof edited === "string"
    ? join(appHome, "store", "artifacts", story.artifact_id, "drift", edited)
    : null;

/** What the person sees before the question. */
export function undoText({ change, later, edited }: Undo, words: Words, look: Look): string {
  return [
    fit(words.goesBack(whatOf(change, words)), look.width),
    ...laterLines(later, words, (line) => fit(line, look.width - 2)),
    ...(edited === undefined ? [] : [look.bad(words.editsGo)]),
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
  { change, later, story, edited }: Undo,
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
      ...(edited === undefined ? {} : { edited_sha256: edited }),
    };
    return { story: await owner.call("promotion.roll_back", wish), isEdited: false };
  } catch (error) {
    if (codeOf(error) !== EDITED) throw error;
    return { story, isEdited: true };
  }
}
