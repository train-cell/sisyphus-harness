/** Whole runs with the real kernel as their record (plan H1, H4; decision 0002). */
import { KernelClient, type RunEvent } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { killKernel, removeHomes } from "../../../protocol/test/client/support/real-kernel.ts";
import { KernelRunStore } from "../../src/kernel/kernel-store.ts";
import { MemoryRunStore } from "../../src/kernel/memory-store.ts";
import { PIECE_BYTES, type RunStore } from "../../src/kernel/run-store.ts";
import { type RunDeps, runTask } from "../../src/loop/run-task.ts";
import { proxyTo } from "../support/kernel-proxy.ts";
import { type KernelHome, kernelHome, submit } from "../support/kernel-run.ts";
import {
  args,
  call,
  calls,
  closeReplays,
  DIALECTS,
  replay,
  says,
  text,
} from "../support/replay.ts";
import { allowAll, passes, TestClock, told, World } from "../support/task.ts";

let at: KernelHome;
const stores: RunStore[] = [];

beforeAll(async () => {
  at = await kernelHome();
});
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  await closeReplays();
});
afterAll(async () => {
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  await removeHomes();
});

const turns = () => [
  calls(
    text("Κοιτάζω. "),
    call("r1", "read"),
    args({ path: "note.md" }),
    call("r2", "read"),
    args({ path: "λείπει.md" }),
  ),
  calls(call("e1", "edit"), args({ path: "note.md", text: "νέο κείμενο" })),
  calls(call("e2", "edit"), args('{"path":"a","path":"b"}')),
  { chunks: [text("μισή απ")], finish: "cut" },
  says(text("Έτοιμο: "), text("fixed.")),
];

async function connect(grant: Parameters<typeof KernelRunStore.connect>[0]["grant"]) {
  const store = await KernelRunStore.connect({ appHome: at.home, grant });
  stores.push(store);
  return store;
}

const depsOf = (world: World, extra: Partial<RunDeps>) => ({
  modelId: "replay-model",
  systemPrompt: "Είσαι βοηθός.",
  host: world,
  gate: allowAll,
  checks: passes,
  clock: new TestClock(),
  random: () => 0.5,
  projectExists: async () => true,
  ...extra,
});

/**
 * Without what is another one in every run: IDs, handles, times, the frames of the text, and which of two reads that run
 * side by side was ready first.
 */
function shapeOf(events: readonly RunEvent[]): unknown[] {
  const call = (event: RunEvent) => Number((event.payload as { call?: number }).call);
  return events
    .filter((event) => event.event_type !== "token_delta")
    .sort((a, b) =>
      a.event_type === "tool_result" && b.event_type === "tool_result" && near(a, b)
        ? call(a) - call(b)
        : a.run_seq - b.run_seq,
    )
    .map((event) => {
      const { entry_id, message, output, effects, ...rest } = event.payload as Record<
        string,
        unknown
      >;
      return [
        event.event_type,
        { ...rest, named: [entry_id, message].map((v) => v !== undefined) },
      ];
    });
}

const near = (a: RunEvent, b: RunEvent) =>
  (a.payload as { turn?: number }).turn === (b.payload as { turn?: number }).turn;

describe.each(DIALECTS)("through %s", (dialect) => {
  it("the kernel and the memory have the same record of the same run", async () => {
    const run = `same-${dialect}`;
    const { contract, grant } = await submit(at.system, run);
    const first = await replay(dialect, turns());
    const world = new World();
    const store = await connect(grant);
    const real = await runTask(
      contract,
      depsOf(world, { provider: first.adapter, store }) as RunDeps,
    );

    const second = await replay(dialect, turns());
    const memory = new MemoryRunStore(contract, () => Date.parse(grant.run.created_at));
    const copy = depsOf(new World(), { provider: second.adapter, store: memory }) as RunDeps;
    const like = await runTask(contract, copy);

    const { events } = await at.system.call("run.events", { run_id: run, limit: 500 });
    // The kernel writes one event more: the submit itself.
    const submitted = shapeOf(events).findIndex((item) => JSON.stringify(item).includes("started"));
    expect(shapeOf(events).slice(submitted)).toEqual(shapeOf(memory.events));
    expect(submitted).toBeLessThanOrEqual(1);
    // The answer in the evidence holds the time at which it came, so its digest is another one.
    const [evidence, finished_utc] = [[expect.stringMatching(/^evidence:/)], expect.any(String)];
    expect(real.receipt).toEqual({ ...like.receipt, evidence, finished_utc });
    expect(real.receipt.terminal_state).toBe("succeeded");
    expect(second.bodies).toEqual(first.bodies);
    // What the model said is in the record as it came, with the text of the attempt that was cut.
    const frames = events.filter((event) => event.event_type === "token_delta");
    const said = frames.map((event) => (event.payload as { text: string }).text).join("");
    expect(said).toBe("Κοιτάζω. μισή απΈτοιμο: fixed.");
  });
});

describe("the session", () => {
  it("has the conversation as one branch, and each message can be read back exactly", async () => {
    const { contract, grant } = await submit(at.system, "branch");
    const { adapter } = await replay("openai", turns());
    const store = await connect(grant);
    await runTask(contract, depsOf(new World(), { provider: adapter, store }) as RunDeps);
    const { events } = await at.system.call("run.events", { run_id: "branch", limit: 500 });
    const payloads = events.map((event) => event.payload as Record<string, unknown>);
    const entries = payloads.flatMap(({ entry_id }) =>
      entry_id === undefined ? [] : [String(entry_id)],
    );
    const branch = await at.system.call("ledger.get_branch", {
      leaf_entry_id: entries.at(-1) ?? "",
    });
    expect(branch.map((entry) => entry.entry_id)).toEqual(entries);
    expect(branch.map((entry) => entry.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "tool",
      "assistant",
      "tool",
      "assistant",
      "tool",
      "assistant",
    ]);
    const goal = payloads.find((payload) => payload.role === "user");
    expect(JSON.parse(await store.read(goal?.message as string[]))).toMatchObject({
      role: "user",
      content: contract.goal,
    });
    const hits = await at.system.call("ledger.session_search", {
      project_id: contract.project.project_id,
      session_id: contract.session_id,
      query: "κοιταζω",
      limit: 5,
    });
    expect(hits.items).toHaveLength(1);
  });
});

describe("the writes of a turn", () => {
  it("are one for a message with its event, so that a turn waits for the drive only a few times", async () => {
    const { contract, grant } = await submit(at.system, "writes");
    const { adapter } = await replay("openai", [
      calls(call("e1", "edit"), args({ path: "note.md", text: "νέο κείμενο" })),
      says(text("Έτοιμο")),
    ]);
    const store = await connect(grant);
    const asked = vi.spyOn(KernelClient.prototype, "call");
    const methods: string[] = [];
    const deps = depsOf(new World(), {
      provider: adapter,
      store,
      observe: (written) => {
        // What was called between the requests of the first and the second turn.
        const phase = written.kind === "event" ? written.event.payload.phase : undefined;
        if (phase !== "request") return;
        if (written.kind === "event" && written.event.payload.turn === 2) {
          methods.push(...asked.mock.calls.map(([method]) => method));
        }
        asked.mockClear();
      },
    });
    await runTask(contract, deps as RunDeps);
    asked.mockRestore();
    expect(methods).toEqual([
      "guards.reserve",
      "guards.settle",
      "run.append_event", // the answer
      "run.append_event", // tool_start, which prepares the effect
      "run.dispatch_effect",
      "run.settle_effect",
      "run.append_event", // the result
      "run.append_event", // the next request
    ]);
  });

  it("keep a message of any length, and none of it when the event is refused", async () => {
    const { contract, grant } = await submit(at.system, "long");
    const store = await connect(grant);
    const said = (content: string) => ({
      type: "status" as const,
      payload: { phase: "input" },
      message: { content, entry: { role: "user" as const, turn: 1, text: content } },
    });
    const seq: number[] = [];
    // Control characters are the longest letters on the wire: six for one.
    for (const letter of ["ώ", "\u0001", '"', "🪨"]) {
      const piece = letter.repeat(PIECE_BYTES / Buffer.byteLength(letter));
      const joined = piece.slice(0, piece.length / 4);
      for (const content of [joined, `a${joined}`, piece, `a${piece}`]) {
        const written = await store.append(said(content));
        seq.push(written.seq);
        expect(written.names.message).toHaveLength(content.length > piece.length ? 2 : 1);
        expect(await store.read(written.names.message ?? [])).toBe(content);
        const { events } = await at.system.call("run.events", {
          run_id: "long",
          after_seq: written.seq - 1,
          limit: 1,
        });
        expect(events[0]?.payload).toEqual({ phase: "input", ...written.names });
      }
    }
    expect(seq).toEqual(seq.map((_, index) => (seq[0] ?? 0) + index));
    const wrong = { ...said("nobody gets this"), nextState: "succeeded" as const };
    await expect(store.append(wrong)).rejects.toMatchObject({ code: "ERR_CONTRACT_RULE" });
    const hits = await at.system.call("ledger.session_search", {
      project_id: contract.project.project_id,
      session_id: contract.session_id,
      query: "nobody",
      limit: 5,
    });
    expect(hits.items).toEqual([]);
  });
});

describe("before anybody sees a thing", () => {
  it("it is in the kernel", async () => {
    const { contract, grant } = await submit(at.system, "first");
    const { adapter } = await replay("openai", turns());
    const store = await connect(grant);
    const asked: Promise<void>[] = [];
    const deps = depsOf(new World(), {
      provider: adapter,
      store,
      observe: (written) => {
        if (written.kind !== "event") return;
        // The read runs beside the loop, so it can only find the event when it was there already.
        const after_seq = written.seq - 1;
        asked.push(
          at.system.call("run.events", { run_id: "first", after_seq, limit: 1 }).then((page) => {
            expect(page.events[0]).toMatchObject({
              run_seq: written.seq,
              event_type: written.event.type,
            });
          }),
        );
      },
    });
    await runTask(contract, deps as RunDeps);
    await Promise.all(asked);
    expect(asked.length).toBeGreaterThan(10);
  });
});

describe("somebody else", () => {
  it("cancels the run: the worker stops in the middle, and the receipt of the kernel stands", async () => {
    const { contract, grant } = await submit(at.system, "cancelled");
    const { adapter, server } = await replay("openai", turns());
    const store = await connect(grant);
    const world = new World();
    world.acts.set("read", async (_call, signal) => {
      await at.owner.call("run.cancel", {
        command_id: "stop-it",
        run_id: "cancelled",
        reason: "Άλλαξα γνώμη",
      });
      // Only the kernel can tell this worker.
      await told(signal);
      throw signal.reason;
    });
    const { receipt } = await runTask(
      contract,
      depsOf(world, { provider: adapter, store }) as RunDeps,
    );
    expect(receipt).toMatchObject({ terminal_state: "cancelled", state_reason: "user_cancelled" });
    const stored = await at.system.call("run.receipt", { run_id: "cancelled" });
    expect(receipt).toEqual(stored.receipt);
    expect(server.player.requests).toHaveLength(1);
  });

  it("answers too late that the run has ended: the worker still gets the receipt", async () => {
    // The kernel writes the receipt first, and then waits for the end of old commands before it answers.
    const { contract, grant } = await submit(at.system, "late");
    const way = await proxyTo(at.home);
    const store = await KernelRunStore.connect({ appHome: way.home, grant, deadlineMs: 3_000 });
    stores.push(store);
    way.keepAnswersTo("run.finish");
    const { adapter } = await replay("openai", turns());
    const deps = depsOf(new World(), { provider: adapter, store });
    const { receipt } = await runTask(contract, deps as RunDeps);
    expect(receipt.terminal_state).toBe("succeeded");
    const stored = await at.system.call("run.receipt", { run_id: "late" });
    expect(receipt).toEqual(stored.receipt);
    await way.cut();
  });

  it("cuts the connection for a moment: the worker finds its way back and goes on", async () => {
    const { contract, grant } = await submit(at.system, "blink");
    const way = await proxyTo(at.home);
    const store = await KernelRunStore.connect({ appHome: way.home, grant });
    stores.push(store);
    const { adapter } = await replay("openai", turns());
    const world = new World();
    world.acts.set("edit", async (planned) => {
      await way.cut();
      await new Promise((done) => setTimeout(done, 400));
      await way.mend();
      return world.act(planned);
    });
    const deps = depsOf(world, { provider: adapter, store });
    const { receipt } = await runTask(contract, deps as RunDeps);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(world.writes.get("note.md")).toBe(1);
    // The store may have heard already that the run has ended. It never took the short cut for a loss.
    expect(store.interrupted.reason).not.toMatchObject({ kind: "lost" });
    await way.cut();
  });

  it("stops the kernel: the worker ends without a receipt, and its tools are told", async () => {
    const own = await kernelHome();
    const { contract, grant } = await submit(own.system, "gone");
    const store = await KernelRunStore.connect({ appHome: own.home, grant, deadlineMs: 500 });
    stores.push(store);
    const { adapter } = await replay("openai", turns().slice(1));
    const world = new World();
    let stopped = false;
    world.acts.set("edit", async (_call, signal) => {
      await killKernel(own.kernel);
      await told(signal);
      stopped = true;
      throw signal.reason;
    });
    const ended = runTask(contract, depsOf(world, { provider: adapter, store }) as RunDeps);
    await expect(ended).rejects.toMatchObject({ code: expect.stringMatching(/^ERR_/) });
    expect(stopped).toBe(true);
    own.system.close();
    own.owner.close();
  });
});
