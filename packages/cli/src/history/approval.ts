/** The word of the person about a change that waits for it (plan §7.4, §10.1). It counts for the version that was on the screen. */

import { randomUUID } from "node:crypto";
import { type AnyChange, isDamaged, isLesson, standingOf } from "@harness/bff/wire";
import type { KernelClient, Proposal, RolloutStory } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import { codeOf } from "../cause.ts";
import { UsageError } from "../errors.ts";
import type { FileChange } from "../tui/changes.ts";
import { idOf, OWNER_NO, shortChange } from "./about.ts";
import { type Change, changeOf, findChange } from "./changes.ts";
import { setAsideFor, trialWords, waitsForTrial } from "./trial.ts";
import type { Words } from "./words.ts";

type Owner = Pick<KernelClient, "call">;

/** A no can come earlier than a yes: then nothing more is spent on trying the change, and its trial ends (plan §10.3). */
const EARLY_NO: ReadonlySet<string> = new Set(["staged", "evaluating"]);

/** The change that a word names, when it waits for the person or when a no may end it already. */
export async function waiting(
  owner: Owner,
  typed: string,
  words: Words,
  { isNo = false } = {},
): Promise<AnyChange> {
  const change = await findChange(owner, typed, words, ["awaiting_approval"]);
  const standing = standingOf(change);
  if (standing !== "awaiting_approval" && !(isNo && EARLY_NO.has(standing)))
    throw new UsageError(words.waitsForNobody(await standingWords(owner, change, words)));
  return change;
}

/** How a change stands, in the words with which `evolve` lists it. One that waits for its trial is written already. */
const standingWords = async (owner: Owner, change: AnyChange, words: Words): Promise<string> =>
  waitsForTrial(change)
    ? trialWords(change, await setAsideFor(owner, [change]), words)
    : words.states[standingOf(change)];

/** The same with everything that a yes is about. Nobody can say yes to what does not read any more. */
export async function readable(
  owner: Owner,
  appHome: string,
  typed: string,
  words: Words,
): Promise<Change & { readonly proposal: Proposal; readonly files: readonly FileChange[] }> {
  const found = await waiting(owner, typed, words);
  const { files, ...change } = await changeOf(owner, appHome, found);
  if (isDamaged(found) || files === null || change.story.is_damaged)
    throw new UsageError(words.onlyBack(shortChange(idOf(found))));
  return { ...change, proposal: found, files };
}

/** A version that came after the person had read this one gets no yes: the digest goes along. */
export function sayYes(owner: Owner, change: Proposal, words: Words): Promise<RolloutStory> {
  const { candidate_id, artifact_id, candidate_sha256: sha256 } = change.candidate;
  const command_id = randomUUID();
  const wish = { command_id, candidate_id, candidate_sha256: sha256 };
  return unlessDecided(owner, change, words, () =>
    isLesson(change)
      ? owner.call("store.approve_and_promote", { command_id, artifact_id, sha256 })
      : owner.call("promotion.approve", wish),
  );
}

export function sayNo(owner: Owner, change: AnyChange, why: string | undefined, words: Words) {
  const candidate_id = idOf(change);
  const reason = why === undefined ? OWNER_NO : oneLine(why, 400);
  const wish = { command_id: randomUUID(), candidate_id, reason };
  return unlessDecided(owner, change, words, () => owner.call("promotion.reject", wish));
}

/** While the question stood here, another window may have answered it. Then the person hears how the change stands now. */
async function unlessDecided<Said>(
  owner: Owner,
  change: AnyChange,
  words: Words,
  say: () => Promise<Said>,
): Promise<Said> {
  try {
    return await say();
  } catch (error) {
    if (codeOf(error) !== "ERR_INVALID_TRANSITION") throw error;
    const { status } = await owner.call("promotion.rollout", { candidate_id: idOf(change) });
    throw new UsageError(words.waitsForNobody(words.states[status]));
  }
}
