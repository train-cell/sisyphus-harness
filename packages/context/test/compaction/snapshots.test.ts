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

it("a message that the record of the run keeps already is named and not sent again", async () => {
  const saved: { messages_manifest: { handle: string; content_sha256: string }[] }[] = [];
  const kernel = {
    call: async (_method: string, params: (typeof saved)[0]) => void saved.push(params),
  } as unknown as KernelClient;
  const sent: string[] = [];
  const memory = new MemoryEvidence();
  const evidence = {
    keep: (project: string, text: string) => {
      sent.push(text);
      return memory.keep(project, text);
    },
    read: memory.read.bind(memory),
  };
  const conversation = conversationOf();
  const input = {
    conversation,
    turnIndex: 1,
    tokenizerProfileId: "letters",
    usage,
    pinned: pinnedOf(),
  };
  await new KernelSnapshots(kernel, evidence).save(input);
  const all = sent.splice(0);
  expect(all).toHaveLength(conversation.messages.length + 1);
  const known = new Set(saved[0]?.messages_manifest.slice(1).map(({ handle }) => handle));
  await new KernelSnapshots(kernel, evidence, undefined, (handle) => known.has(handle)).save(input);
  // Only the prefix stands in no event.
  expect(sent).toEqual([all[0]]);
  expect(saved[1]).toEqual(saved[0]);
});
