/** A context that was kept is given back only when it is still what was saved (plan A). */

import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ContractTypes } from "@harness/protocol";
import { expect, it } from "vitest";
import { KernelSnapshots, type SnapshotInput } from "../../src/compaction/snapshots.ts";
import { type EvidenceStore, KernelEvidence } from "../../src/evidence/store.ts";
import { pinnedOf } from "../support/contract.ts";
import { type Session, testKernel } from "../support/kernel.ts";
import { usage } from "../support/session.ts";

type HookExecution = ContractTypes["HookExecution"];

const kernel = testKernel();
const pinned = pinnedOf();
const turnOf = (session: Session, turnIndex: number): SnapshotInput => ({
  conversation: session.talk(),
  turnIndex,
  tokenizerProfileId: "estimate-without-tokenizer",
  usage,
  pinned,
});

it("a message whose content is another one now ends in an error, and in no other conversation", async () => {
  const session = await kernel.session();
  const input = turnOf(session, 1);
  await kernel.snapshots.save(input);
  expect((await session.restored(1))?.digest).toBe(input.conversation.digest);
  const evidence = new KernelEvidence(kernel.system);
  const [other = ""] = await evidence.keep(pinned.project_id, '{"role":"user","content":"άλλο"}');
  // Somebody has changed the file of the kernel: one message names the content of another one, which is there too.
  const ledger = new DatabaseSync(join(kernel.home, "state", "ledger.sqlite"));
  try {
    const row = ledger
      .prepare(
        "SELECT messages_manifest_json AS manifest FROM session_turn_snapshots WHERE session_id = ?",
      )
      .get(session.id);
    const manifest = (JSON.parse(String(row?.manifest)) as object[]).map((ref, place) =>
      place === 2 ? { ...ref, handle: other } : ref,
    );
    ledger
      .prepare("UPDATE session_turn_snapshots SET messages_manifest_json = ? WHERE session_id = ?")
      .run(JSON.stringify(manifest), session.id);
  } finally {
    ledger.close();
  }
  await expect(session.restored(1)).rejects.toMatchObject({ code: "ERR_SNAPSHOT_DAMAGED" });
});

it("a turn is saved with the hooks that ran in it, and with none when nobody tells of hooks", async () => {
  const session = await kernel.session();
  const ran: HookExecution = {
    hook_id: "check-1",
    event: "PreToolUse",
    status: "ok",
    duration_ms: 12,
    output_bytes: 0,
  };
  const hooksOf = (turn: number) => (turn === 3 ? [ran] : []);
  const evidence = new KernelEvidence(kernel.system);
  await new KernelSnapshots(kernel.system, evidence, hooksOf).save(turnOf(session, 3));
  await new KernelSnapshots(kernel.system, evidence).save(turnOf(session, 4));
  const kept = [await session.turn(3), await session.turn(4)];
  expect(kept.map((turn) => turn?.hooks_executed)).toEqual([[ran], []]);
  // A turn that is saved again with other hooks is another turn, and the kernel takes no second one.
  await expect(
    new KernelSnapshots(kernel.system, evidence).save(turnOf(session, 3)),
  ).rejects.toMatchObject({ code: "ERR_TURN_TAKEN" });
});

it("a message that the record of the run keeps already is named and not sent again", async () => {
  const [first, second] = [await kernel.session(), await kernel.session()];
  const real = new KernelEvidence(kernel.system);
  const sent: string[] = [];
  // watches: what is sent to the real store
  const evidence: EvidenceStore = {
    keep: (project, text) => {
      sent.push(text);
      return real.keep(project, text);
    },
    read: (project, handles) => real.read(project, handles),
  };
  const input = turnOf(first, 1);
  await new KernelSnapshots(kernel.system, evidence).save(input);
  const all = sent.splice(0);
  expect(all).toHaveLength(input.conversation.messages.length + 1);
  const manifest = (await first.turn(1))?.messages_manifest as { handle: string }[] | undefined;
  const known = new Set(manifest?.slice(1).map(({ handle }) => handle));
  const isKept = (handle: string) => known.has(handle);
  await new KernelSnapshots(kernel.system, evidence, undefined, isKept).save(turnOf(second, 1));
  // Only the prefix stands in no event.
  expect(sent).toEqual([all[0]]);
  expect((await second.turn(1))?.messages_manifest).toEqual(manifest);
  expect((await second.restored(1))?.messages).toEqual(input.conversation.messages);
});
