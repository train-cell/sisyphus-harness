/** A context that was kept is given back only when it is still what was saved (plan A). */
import type { KernelClient } from "@harness/protocol";
import { expect, it } from "vitest";
import { KernelSnapshots } from "../../src/compaction/snapshots.ts";
import { MemoryEvidence } from "../../src/evidence/store.ts";
import { pinnedOf } from "../support/contract.ts";
import { conversationOf, model, usage } from "../support/session.ts";

it("a message whose content is another one now ends in an error, and in no other conversation", async () => {
  let manifest: { handle: string }[] = [];
  const kernel = {
    call: async (method: string, params: { messages_manifest: typeof manifest }) => {
      if (method === "ledger.save_turn_snapshot") manifest = params.messages_manifest;
      return { messages_manifest: manifest };
    },
  } as unknown as KernelClient;
  const evidence = new MemoryEvidence();
  const snapshots = new KernelSnapshots(kernel, evidence);
  const conversation = conversationOf();
  const pinned = pinnedOf();
  await snapshots.save({
    conversation,
    turnIndex: 1,
    tokenizerProfileId: "letters",
    usage,
    pinned,
  });
  const at = {
    projectId: pinned.project_id,
    sessionId: conversation.sessionId,
    turnIndex: 1,
    model,
    effort: null,
  };
  expect((await snapshots.restore(at))?.digest).toBe(conversation.digest);
  const [other = ""] = await evidence.keep(pinned.project_id, '{"role":"user","content":"άλλο"}');
  manifest = manifest.map((ref, place) => (place === 2 ? { ...ref, handle: other } : ref));
  await expect(snapshots.restore(at)).rejects.toMatchObject({ code: "ERR_SNAPSHOT_DAMAGED" });
});
