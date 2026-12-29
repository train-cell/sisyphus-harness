/** Whole runs with the real kernel as their record (plan H1, H4; decision 0002). */
import type { RunEvent } from "@harness/protocol";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { killKernel } from "../../../protocol/test/client/support/real-kernel.ts";
import { KernelRunStore } from "../../src/kernel/kernel-store.ts";
import { MemoryRunStore } from "../../src/kernel/memory-store.ts";
import { type NewEvent, PIECE_BYTES } from "../../src/kernel/run-store.ts";
import { proxyTo } from "../support/kernel-proxy.ts";
import { kernelHome, submit } from "../support/kernel-run.ts";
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
import { closePlaces, closeTasks, OLD_NOTE, Place, sharedKernel, told } from "../support/task.ts";

const stores: KernelRunStore[] = [];

afterEach(closeReplays);
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  await closePlaces();
});
afterAll(closeTasks);

/** Another connection of the worker of this place, over this home. */
async function storeOver(appHome: string, { grant }: Place, deadlineMs?: number) {
  const limit = deadlineMs === undefined ? {} : { deadlineMs };
  const store = await KernelRunStore.connect({ appHome, grant, ...limit });
  stores.push(store);
  return store;
}

const turns = () => [
  calls(
    text("Κοιτάζω. "),
    call("r1", "read"),
    args({ path: "note.md" }),
    call("r2", "read"),
    args({ path: "λείπει.md" }),
  ),
  calls(call("e1", "write"), args({ ...OLD_NOTE, text: "νέο κείμενο" })),
  calls(call("e2", "write"), args('{"path":"a","path":"b"}')),
  { chunks: [text("μισή απ")], finish: "cut" },
  says(text("Έτοιμο: "), text("fixed.")),
];

/** Writes everything that the record of the kernel gets into one in memory too, in the same order. */
function alsoInMemory(at: Place): MemoryRunStore {
  const { store } = at;
  const memory = new MemoryRunStore(at.contract, () => Date.parse(at.grant.run.created_at));
  const { append, dispatch, settle, text: say, reserve, settleCharge, finish } = store;
  const ids = new Map<string, string>();
  const same = (id: string) => ids.get(id) ?? id;
  // watches: everything that the real store is told. It answers, and the memory gets the same words.
  store.append = async (event: NewEvent) => {
    const [real, copy] = [await append.call(store, event), await memory.append(event)];
    for (const [n, id] of real.effectIds.entries()) ids.set(id, copy.effectIds[n] ?? "");
    return real;
  };
  store.text = async (words) => {
    await say.call(store, words);
    await memory.text(words);
  };
  store.dispatch = async (id) => {
    await dispatch.call(store, id);
    await memory.dispatch(same(id));
  };
  store.settle = async (id, end) => {
    await settle.call(store, id, end);
    await memory.settle(same(id), end);
  };
  store.reserve = async (wish) => {
    const id = await reserve.call(store, wish);
    ids.set(id, await memory.reserve(wish));
    return id;
  };
  store.settleCharge = async (id, end) => {
    await settleCharge.call(store, id, end);
    await memory.settleCharge(same(id), end);
  };
  store.finish = async (receipt) => {
    const kept = await finish.call(store, receipt);
    await memory.finish(receipt);
    return kept;
  };
  return memory;
}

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
    const { adapter } = await replay(dialect, turns());
    const at = await Place.make();
    const memory = alsoInMemory(at);
    const { receipt, events } = await at.run(adapter);
    // The kernel writes one event more: the submit itself.
    const submitted = shapeOf(events).findIndex((item) => JSON.stringify(item).includes("started"));
    expect(shapeOf(events).slice(submitted)).toEqual(shapeOf(memory.events));
    expect(submitted).toBeLessThanOrEqual(1);
    expect(await memory.receipt()).toEqual(receipt);
    expect(receipt.terminal_state).toBe("succeeded");
    const states = (await at.effects()).map(({ state, target }) => [target, state]);
    expect([...memory.effects.values()].map(({ state, target }) => [target, state])).toEqual(
      states,
    );
    // What the model said is in the record as it came, with the text of the attempt that was cut.
    const frames = events.filter((event) => event.event_type === "token_delta");
    const said = frames.map((event) => (event.payload as { text: string }).text).join("");
    expect(said).toBe("Κοιτάζω. μισή απΈτοιμο: fixed.");
  });
});

describe("the session", () => {
  it("has the conversation as one branch, and each message can be read back exactly", async () => {
    const { adapter } = await replay("openai", turns());
    const at = await Place.make();
    const { contract, store } = at;
    const { events } = await at.run(adapter);
    const { system } = await sharedKernel();
    const payloads = events.map((event) => event.payload as Record<string, unknown>);
    const entries = payloads.flatMap(({ entry_id }) =>
      entry_id === undefined ? [] : [String(entry_id)],
    );
    const branch = await system.call("ledger.get_branch", {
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
    const hits = await system.call("ledger.session_search", {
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
    const { adapter } = await replay("openai", [
      calls(call("e1", "write"), args({ ...OLD_NOTE, text: "νέο κείμενο" })),
      says(text("Έτοιμο")),
    ]);
    const at = await Place.make();
    // Only the record goes this way. The tools ask the kernel over their own connection.
    const way = await proxyTo((await sharedKernel()).home);
    const store = await storeOver(way.home, at);
    const methods: string[] = [];
    await at.run(adapter, {
      store,
      observe: (written) => {
        // What was called between the requests of the first and the second turn.
        const phase = written.kind === "event" ? written.event.payload.phase : undefined;
        if (phase !== "request") return;
        const asked = way.asked.splice(0).filter((method) => method !== "run.heartbeat");
        if (written.kind === "event" && written.event.payload.turn === 2) methods.push(...asked);
      },
    });
    expect(methods).toEqual([
      "guards.reserve",
      "guards.settle",
      "trust.redact_many", // Whether a stored key is in the answer. It writes nothing, as the two below it.
      "run.append_event", // the answer
      "trust.redact_many", // in the line about the call
      "run.append_event", // tool_start, which prepares the effect
      "run.dispatch_effect",
      "run.settle_effect",
      "trust.redact_many", // in what it gave back
      "run.append_event", // the result
      "run.append_event", // the next request
    ]);
    await store.close();
    await way.cut();
  });

  it("are one for the same content, and a content that nobody has answered for is written again", async () => {
    const at = await Place.make();
    const way = await proxyTo((await sharedKernel()).home);
    const store = await storeOver(way.home, at);
    const writes = () => way.asked.splice(0).filter((method) => method === "store.put_blob").length;
    const [one] = await store.keep("ίδιο");
    expect(await store.keep("ίδιο")).toEqual([one]);
    await store.keep("άλλο");
    expect(writes()).toBe(2);
    expect(await store.read([one ?? ""])).toBe("ίδιο");
    await store.close();

    // The kernel gets it, and the run never hears whether it is on the disk.
    const deaf = await storeOver(way.home, at, 500);
    way.keepAnswersTo("store.put_blob");
    await expect(deaf.keep("χωρίς απάντηση")).rejects.toMatchObject({ code: expect.any(String) });
    way.keepAnswersTo("nothing any more");
    await way.cut();
    await way.mend();
    way.asked.splice(0);
    const [again] = await deaf.keep("χωρίς απάντηση");
    expect(writes()).toBe(1);
    expect(await at.store.read([again ?? ""])).toBe("χωρίς απάντηση");
    await deaf.close();
    await way.cut();
  });

  it("keep a message of any length, and none of it when the event is refused", async () => {
    const at = await Place.make();
    const { contract, store } = at;
    const { system } = await sharedKernel();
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
        const { events } = await system.call("run.events", {
          run_id: at.runId,
          after_seq: written.seq - 1,
          limit: 1,
        });
        expect(events[0]?.payload).toEqual({ phase: "input", ...written.names });
      }
    }
    expect(seq).toEqual(seq.map((_, index) => (seq[0] ?? 0) + index));
    const wrong = { ...said("nobody gets this"), nextState: "succeeded" as const };
    await expect(store.append(wrong)).rejects.toMatchObject({ code: "ERR_CONTRACT_RULE" });
    const hits = await system.call("ledger.session_search", {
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
    const { adapter } = await replay("openai", turns());
    const at = await Place.make();
    const { system } = await sharedKernel();
    const asked: Promise<void>[] = [];
    await at.run(adapter, {
      observe: (written) => {
        if (written.kind !== "event") return;
        // The read runs beside the loop, so it can only find the event when it was there already.
        const look = { run_id: at.runId, after_seq: written.seq - 1, limit: 1 };
        asked.push(
          system.call("run.events", look).then((page) => {
            expect(page.events[0]).toMatchObject({
              run_seq: written.seq,
              event_type: written.event.type,
            });
          }),
        );
      },
    });
    await Promise.all(asked);
    expect(asked.length).toBeGreaterThan(10);
  });
});

describe("somebody else", () => {
  it("cancels the run: the worker stops in the middle, and the receipt of the kernel stands", async () => {
    const { adapter, server } = await replay("openai", turns());
    const at = await Place.make();
    at.before.set("read", async (_call, signal) => {
      await at.cancel();
      // Only the kernel can tell this worker.
      await told(signal);
    });
    const { receipt } = await at.run(adapter);
    expect(receipt).toMatchObject({ terminal_state: "cancelled", state_reason: "user_cancelled" });
    expect(receipt).toEqual(await at.receipt());
    expect(server.player.requests).toHaveLength(1);
  });

  it("answers too late that the run has ended: the worker still gets the receipt", async () => {
    // The kernel writes the receipt first, and then waits for the end of old commands before it answers.
    const at = await Place.make();
    const way = await proxyTo((await sharedKernel()).home);
    const store = await storeOver(way.home, at, 3_000);
    way.keepAnswersTo("run.finish");
    const { adapter } = await replay("openai", turns());
    const { receipt } = await at.run(adapter, { store });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(receipt).toEqual(await at.receipt());
    await way.cut();
  });

  it("cuts the connection for a moment: the worker finds its way back and goes on", async () => {
    const at = await Place.make();
    const way = await proxyTo((await sharedKernel()).home);
    const store = await storeOver(way.home, at);
    const { adapter } = await replay("openai", turns());
    at.before.set("write", async () => {
      await way.cut();
      await new Promise((done) => setTimeout(done, 400));
      await way.mend();
    });
    const { receipt, effects } = await at.run(adapter, { store });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(at.text("note.md")).toBe("νέο κείμενο");
    expect(effects.map(({ state }) => state)).toEqual(["confirmed"]);
    // The store may have heard already that the run has ended. It never took the short cut for a loss.
    expect(store.interrupted.reason).not.toMatchObject({ kind: "lost" });
    await way.cut();
  });

  it("stops the kernel: the worker ends without a receipt, and its tools are told", async () => {
    const own = await kernelHome();
    const { root } = (await Place.make()).contract.project;
    const project = { project_id: "demo", root, display_name: "Δοκιμή" };
    const { grant } = await submit(own.system, "gone", { project });
    const at = await Place.hold(own, grant);
    const store = await storeOver(own.home, at, 500);
    const { adapter } = await replay("openai", turns().slice(1));
    let stopped = false;
    at.before.set("write", async (_call, signal) => {
      await killKernel(own.kernel);
      await told(signal);
      stopped = true;
    });
    await expect(at.run(adapter, { store })).rejects.toMatchObject({
      code: expect.stringMatching(/^ERR_/),
    });
    expect(stopped).toBe(true);
    // The change was not made any more.
    expect(at.text("note.md")).toBe("παλιό κείμενο");
    own.system.close();
    own.owner.close();
  });
});
