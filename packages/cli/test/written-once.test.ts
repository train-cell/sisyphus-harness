/**
 * A message is written into the store once (plan §7.3, §19.9 round 2): the next task of a conversation keeps its context by the names that the
 * messages have there already, however long the conversation is. Real runs over the real kernel.
 * stands in: the replay server, for a model, which would cost money.
 */
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { KernelClient } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { keptBefore } from "../src/work/context.ts";
import { flat } from "./support/team.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await closeReplays();
});
afterAll(() => shop.close());

const handleOf = (bytes: Buffer) =>
  `evidence://${createHash("sha256").update(bytes).digest("hex")}`;

/** The names of the texts that one task has written into the store by themselves. */
async function writtenBy(...words: string[]): Promise<string[]> {
  // watches: what the runs ask of the real kernel
  const asked = vi.spyOn(KernelClient.prototype, "call");
  const done = await shop.cli(["run", ...words]);
  expect(done.exit, flat(done)).toBe(0);
  const written = asked.mock.calls.flatMap(([method, params]) =>
    method === "store.put_blob"
      ? [handleOf(Buffer.from((params as { data_hex: string }).data_hex, "hex"))]
      : [],
  );
  asked.mockRestore();
  return written;
}

it("the next task writes no message a second time, and its first context can still be read whole", async () => {
  const { system } = shop.at;
  await shop.scene([
    ...["c1", "c2", "c3"].map((id) => calls(call(id, "read"), args({ path: "a.txt" }))),
    says(text("Έχει μία γραμμή.")),
    says(text("Ναι.")),
  ]);
  await writtenBy("Διάβασε το a.txt τρεις φορές");
  const { sessions } = await system.call("ledger.session_list", { limit: 1 });
  const session_id = sessions[0]?.session_id ?? "";
  const project_id = sessions[0]?.project_id ?? "";
  const { nodes } = await system.call("ledger.session_entries", {
    ...{ session_id, after: 0, limit: 100 },
  });
  const before = new Set(nodes.flatMap(({ message }) => message ?? []));
  expect(before.size).toBeGreaterThan(7);

  const written = await writtenBy("--continue", "Σίγουρα;");
  expect(written.filter((handle) => before.has(handle))).toEqual([]);

  const turn_index = Math.max(...nodes.map(({ entry }) => entry.turn_index)) + 1;
  const { messages_manifest } = await system.call("ledger.get_turn_snapshots", {
    ...{ session_id, turn_index },
  });
  const refs = messages_manifest as unknown as { handle: string; content_sha256: string }[];
  expect(refs.filter(({ handle }) => before.has(handle))).toHaveLength(before.size);
  for (const { handle, content_sha256 } of refs) {
    const sha256 = handle.replace("evidence://", "");
    const { data_hex } = await system.call("store.get_blob", { sha256, project_id });
    expect(handleOf(Buffer.from(data_hex, "hex"))).toBe(`evidence://${content_sha256}`);
  }
});

it("a fork stays in the project of its conversation, and its first task writes none of the old messages either", async () => {
  const { system } = shop.at;
  await shop.scene([says(text("Έχει μία γραμμή.")), says(text("Ναι."))]);
  await writtenBy("Τι έχει το a.txt;");
  const { runs } = await system.call("run.list", { origin_id: "user", limit: 1 });
  const forked = await shop.cli(["fork", runs[0]?.run_id ?? "", "--json"]);
  expect(forked.exit, flat(forked)).toBe(0);
  const { session_id } = forked.json() as { session_id: string };
  const { sessions } = await system.call("ledger.session_list", { limit: 2 });
  expect(sessions.map((session) => session.session_id)).toContain(session_id);
  expect(new Set(sessions.map(({ project_id }) => project_id)).size).toBe(1);
  const { nodes } = await system.call("ledger.session_entries", {
    ...{ session_id, after: 0, limit: 100 },
  });
  const before = new Set(nodes.flatMap(({ message }) => message ?? []));
  expect(before.size).toBeGreaterThan(1);
  const written = await writtenBy("--session", session_id, "Σίγουρα;");
  expect(written.filter((handle) => before.has(handle))).toEqual([]);
});

it("a message that is not in the store any more is never named: the task ends before the model is asked", async () => {
  const { system, home } = shop.at;
  const server = await shop.scene([says(text("Έχει μία γραμμή.")), says(text("Ναι."))]);
  await writtenBy("Τι έχει το a.txt;");
  const asked = server.player.requests.length;
  const { sessions } = await system.call("ledger.session_list", { limit: 1 });
  const session_id = sessions[0]?.session_id ?? "";
  const { nodes } = await system.call("ledger.session_entries", {
    ...{ session_id, after: 0, limit: 100 },
  });
  const [gone = ""] = nodes.findLast(({ message }) => message !== null)?.message ?? [];
  rmSync(join(home, "store", "blobs", gone.replace("evidence://", "")));
  const done = await shop.cli(["run", "--continue", "Σίγουρα;"]);
  expect(done.exit).not.toBe(0);
  expect(server.player.requests).toHaveLength(asked);
});

it("the names count only in the project that has the messages, and none are known without a history", () => {
  const kept = { projectId: "one", handles: ["evidence://a"] };
  const history = { entry: null, turn: 0, messages: [], kept };
  expect([...keptBefore(history, "one")]).toEqual(["evidence://a"]);
  expect([...keptBefore(history, "two")]).toEqual([]);
  expect([...keptBefore(undefined, "one")]).toEqual([]);
});
