/**
 * Compaction with the real kernel: killed at each step, killed in the kernel at each commit, and twice at once. After all
 * of it there is one handoff for each session and epoch (plan H6, A "Promotion and evidence").
 */
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { KernelClient } from "@harness/protocol";
import { runProgram, runUntilFault } from "@harness/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  killKernel,
  makeHome,
  type RunningKernel,
  removeHomes,
  startKernel,
} from "../../../protocol/test/client/support/real-kernel.ts";
import { COMPACTION_STEPS, compact } from "../../src/compaction/compact.ts";
import { KernelHandoffs } from "../../src/compaction/handoffs.ts";
import { KernelSnapshots } from "../../src/compaction/snapshots.ts";
import { extractSummary } from "../../src/compaction/summary.ts";
import { KernelCounter } from "../../src/counting/counter.ts";
import { KernelEvidence } from "../../src/evidence/store.ts";
import { pinnedOf } from "../support/contract.ts";
import { conversationOf, model, usage, work } from "../support/session.ts";

const PROGRAM = fileURLToPath(new URL("../support/compact-program.ts", import.meta.url));
const pinned = pinnedOf();
const profile = "estimate-without-tokenizer";

let home = "";
let kernel: RunningKernel;
let system: KernelClient;

beforeAll(async () => {
  home = await makeHome();
  kernel = await startKernel(home);
  system = await KernelClient.connect({ appHome: home, as: "system" });
});
afterAll(async () => {
  system?.close();
  if (kernel !== undefined) await killKernel(kernel);
  await removeHomes();
});

const storesOf = (client: KernelClient) => {
  const snapshots = new KernelSnapshots(client, new KernelEvidence(client));
  return {
    snapshots,
    handoffs: new KernelHandoffs(client),
    counter: new KernelCounter(client, model.id),
  };
};

/** A session whose turn 1 is in the kernel. */
async function session(): Promise<string> {
  const { session_id } = await system.call("ledger.session_create", {
    surface: "tui",
    mode: "ask",
    model_profile: "replay",
    project_id: pinned.project_id,
  });
  const conversation = conversationOf(work(), { sessionId: session_id });
  const turn = { conversation, turnIndex: 1, tokenizerProfileId: profile, usage, pinned };
  await storesOf(system).snapshots.save(turn);
  return session_id;
}

const at = (sessionId: string, turnIndex: number) => ({
  projectId: pinned.project_id,
  sessionId,
  turnIndex,
  model,
  effort: null,
});

const program = (sessionId: string, said: string) => ({
  command: process.execPath,
  args: [PROGRAM, home, sessionId, said],
  env: {},
});

async function ends(sessionId: string, said: string) {
  const run = await runProgram(program(sessionId, said));
  expect(run.exitCode, run.stderr).toBe(0);
  return JSON.parse(run.stdout) as { outcome: string; epoch: number; digest: string };
}

/** What is in the file of the kernel, and not what a method says about it. */
function rowsOf(sessionId: string): { handoffs: number; diffs: string[] } {
  const ledger = new DatabaseSync(join(home, "state", "ledger.sqlite"), { readOnly: true });
  try {
    const { count } = ledger
      .prepare("SELECT count(*) AS count FROM compaction_handoffs WHERE session_id = ?")
      .get(sessionId) as { count: number };
    const diffs = ledger
      .prepare(
        "SELECT compaction_diff_json AS diff FROM session_turn_snapshots WHERE session_id = ? AND compaction_diff_json IS NOT NULL",
      )
      .all(sessionId) as { diff: string }[];
    return { handoffs: count, diffs: diffs.map(({ diff }) => diff) };
  } finally {
    ledger.close();
  }
}

async function isWhole(sessionId: string, digest: string): Promise<void> {
  const { handoffs, diffs } = rowsOf(sessionId);
  expect(handoffs).toBe(1);
  expect(diffs).toHaveLength(1);
  expect(JSON.parse(diffs[0] ?? "")).toMatchObject({
    all_pinned_match: true,
    mismatched_fields: [],
  });
  const restored = await storesOf(system).snapshots.restore(at(sessionId, 2));
  expect(restored?.digest).toBe(digest);
  expect(restored?.epoch).toBe(1);
}

describe("the context of a turn", () => {
  it("comes back from the kernel letter by letter, and only for its project", async () => {
    const id = await session();
    const { snapshots } = storesOf(system);
    const restored = await snapshots.restore(at(id, 1));
    expect(restored?.digest).toBe(conversationOf(work(), { sessionId: id }).digest);
    expect(restored?.prefix.sha256).toBe(conversationOf().prefix.sha256);
    expect(await snapshots.restore(at(id, 7))).toBeNull();
    await expect(
      snapshots.restore({ ...at(id, 1), projectId: "proj-other" }),
    ).rejects.toMatchObject({
      code: "ERR_EVIDENCE_NOT_FOUND",
    });
  });

  it("names the program where the program spoke, and the person where they did", async () => {
    const sessionId = await session();
    const words = { role: "user", content: "Τρία τεστ απέτυχαν.", timestamp: 1 } as const;
    const conversation = conversationOf([words, { ...words, by: "program" }], { sessionId });
    const turn = { conversation, turnIndex: 2, tokenizerProfileId: profile, usage, pinned };
    await storesOf(system).snapshots.save(turn);
    const { messages_manifest } = await system.call("ledger.get_turn_snapshots", {
      session_id: sessionId,
      turn_index: 2,
    });
    const roles = (messages_manifest as { role: string }[]).map(({ role }) => role);
    expect(roles).toEqual(["program", "user", "program"]);
  });

  it("is saved once: the same again changes nothing, and another one for the turn is refused", async () => {
    const id = await session();
    const { snapshots } = storesOf(system);
    const same = {
      conversation: conversationOf(work(), { sessionId: id }),
      turnIndex: 1,
      tokenizerProfileId: profile,
      usage,
      pinned,
    };
    await snapshots.save(same);
    const other = { ...same, conversation: conversationOf(work(2), { sessionId: id }) };
    await expect(snapshots.save(other)).rejects.toMatchObject({ code: "ERR_TURN_TAKEN" });
  });
});

describe("kill -9 of the program that compacts", () => {
  it.each(COMPACTION_STEPS)(
    "at the step %s: the next one ends with one handoff",
    async (step) => {
      const id = await session();
      await runUntilFault({ ...program(id, "πρώτη φορά"), fault: `context.compaction.${step}` });
      const second = await ends(id, "δεύτερη φορά");
      expect(second).toMatchObject({ outcome: "compacted", epoch: 1 });
      await isWhole(id, second.digest);
      // And a third one, after everything was done, finds what is there.
      expect(await ends(id, "τρίτη φορά")).toEqual(second);
      await isWhole(id, second.digest);
    },
    60_000,
  );
});

describe("two programs at once", () => {
  it("write one handoff and end with the same context", async () => {
    const id = await session();
    const both = await Promise.all([ends(id, "η μία"), ends(id, "the other")]);
    expect(both[0]).toEqual(both[1]);
    await isWhole(id, both[0]?.digest ?? "");
  });
});

describe("kill -9 of the kernel", () => {
  it("at every commit and every answer of a compaction: it goes on with the next kernel, with one handoff", async () => {
    const POINTS = [
      "ledger.tx.before_commit",
      "ledger.tx.after_commit",
      "kernel.reply.before_send",
    ];
    let kills = 0;
    for (const point of POINTS) {
      for (let visit = 1; visit <= 60; visit += 2) {
        const id = await session();
        await killKernel(kernel);
        const first = await startKernel(home, `${point}:${visit}`);
        kernel = first;
        const conversation = conversationOf(work(), { sessionId: id });
        const once = () =>
          compact(
            { conversation, turnIndex: 2, keepTokens: 60, tokenizerProfileId: profile, usage },
            { ...storesOf(system), readState: async () => pinned, writer: extractSummary },
          );
        // Whoever starts kernels sees that this one is gone and starts the next one.
        const next = first.exited.then(async () => {
          kernel = await startKernel(home);
        });
        // A write goes on with the next kernel by itself. A read that was cut off is an error, and then the whole
        // compaction is made again, from the conversation as it was.
        const result = await once().catch(async () => {
          await next;
          return once();
        });
        expect(result.outcome, `${point}:${visit}`).toBe("compacted");
        const died = first.child.signalCode === "SIGKILL";
        if (!died) await killKernel(first);
        await next;
        await isWhole(id, result.conversation.digest);
        if (!died) break;
        kills += 1;
      }
    }
    expect(kills).toBeGreaterThan(6);
  }, 240_000);
});
