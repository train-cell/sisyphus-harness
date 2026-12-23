/** A context that was kept is given back only when it is still what was saved (plan A). */
import type { ContractTypes, KernelClient } from "@harness/protocol";
import { expect, it } from "vitest";
import { KernelSnapshots } from "../../src/compaction/snapshots.ts";
import { MemoryEvidence } from "../../src/evidence/store.ts";
import { pinnedOf } from "../support/contract.ts";
import { conversationOf, model, usage } from "../support/session.ts";

type HookExecution = ContractTypes["HookExecution"];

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

it("a turn is saved with the hooks that ran in it, and with none when nobody tells of hooks", async () => {
  const saved: unknown[] = [];
  const kernel = {
    call: async (_method: string, params: { hooks_executed: unknown }) => {
      saved.push(params.hooks_executed);
      return {};
    },
  } as unknown as KernelClient;
  const ran: HookExecution = {
    hook_id: "check-1",
    event: "PreToolUse",
    status: "ok",
    duration_ms: 12,
    output_bytes: 0,
  };
  const input = {
    conversation: conversationOf(),
    turnIndex: 3,
    tokenizerProfileId: "letters",
    usage,
    pinned: pinnedOf(),
  };
  const hooksOf = (turn: number) => (turn === 3 ? [ran] : []);
  await new KernelSnapshots(kernel, new MemoryEvidence(), hooksOf).save(input);
  await new KernelSnapshots(kernel, new MemoryEvidence()).save(input);
  expect(saved).toEqual([[ran], []]);
});
