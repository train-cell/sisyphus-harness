/** The word of the person about a change that waits for it (plan §7.4, §10.1). It counts for the version that was on the screen. */
import { randomUUID } from "node:crypto";
import type { KernelClient, Proposal, RolloutStory } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import { UsageError } from "../errors.ts";
import { findChange, isLesson, standingOf } from "./changes.ts";
import type { Words } from "./words.ts";

type Owner = Pick<KernelClient, "call">;

/** The code that the record keeps when the person gives no reason. */
const OWNER_NO = "OWNER_NO";

/** The change that a word names, when it waits for the person. */
export async function waiting(owner: Owner, typed: string, words: Words): Promise<Proposal> {
  const change = await findChange(owner, typed, words, ["awaiting_approval"]);
  const standing = standingOf(change);
  if (standing !== "awaiting_approval")
    throw new UsageError(words.waitsForNobody(words.states[standing]));
  return change;
}

/** A version that came after the person had read this one gets no yes: the digest goes along. */
export function sayYes(owner: Owner, change: Proposal): Promise<RolloutStory> {
  const { candidate_id, artifact_id, candidate_sha256: sha256 } = change.candidate;
  const command_id = randomUUID();
  if (isLesson(change))
    return owner.call("store.approve_and_promote", { command_id, artifact_id, sha256 });
  const wish = { command_id, candidate_id, candidate_sha256: sha256 };
  return owner.call("promotion.approve", wish);
}

export function sayNo(owner: Owner, change: Proposal, why: string | undefined) {
  const { candidate_id } = change.candidate;
  const reason = why === undefined ? OWNER_NO : oneLine(why, 400);
  return owner.call("promotion.reject", { command_id: randomUUID(), candidate_id, reason });
}

/** What comes after a yes. */
export const afterYes = ({ status }: RolloutStory, words: Words): string =>
  status === "promoted" ? words.inUseNow : words.goesOn;
