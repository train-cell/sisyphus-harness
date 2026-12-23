/**
 * Going on with the run of a lost worker (plan H1). The first worker is stopped after every single write, one after the
 * other, and a second one goes on from the record. No change is made twice, and the conversation stays the same.
 */

import type { EffectOutcome } from "@harness/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { defaultRows, type FeatureFlag, FlagSet } from "../../src/flags/registry.ts";
import { MemoryRunStore } from "../../src/kernel/memory-store.ts";
import type { NewEvent } from "../../src/kernel/run-store.ts";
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
import { contractOf, lines, payloads, run, type TaskOptions, World } from "../support/task.ts";

afterEach(closeReplays);

/** The worker dies here. Nothing after it reaches the record. */
class Died extends Error {}

/** A record whose worker dies before or after the write with the given number. */
class MortalStore extends MemoryRunStore {
  #left: number;
  readonly #after: boolean;
  dead = false;

  constructor(writes: number, after: boolean) {
    super(contractOf());
    this.#left = writes;
    this.#after = after;
  }

  async #write<T>(act: () => Promise<T>): Promise<T> {
    if (this.dead) throw new Died();
    this.#left -= 1;
    if (this.#left < 0 && !this.#after) this.dead = true;
    if (this.dead) throw new Died();
    const result = await act();
    if (this.#left < 0) {
      this.dead = true;
      throw new Died();
    }
    return result;
  }

  override append = (event: NewEvent) => this.#write(() => super.append(event));
  override dispatch = (id: string) => this.#write(() => super.dispatch(id));
  override settle = (id: string, to: EffectOutcome) => this.#write(() => super.settle(id, to));
}

const turns = () => [
  calls(
    text("Κοιτάζω"),
    call("r1", "read"),
    args({ path: "note.md" }),
    call("e1", "edit"),
    args({ path: "a.md", text: "πρώτο" }),
  ),
  calls(call("e2", "edit"), args({ path: "b.md", text: "second" })),
  says(text("Έτοιμο")),
];

/** The first worker dies at a write. Null when the run ended before that write came. */
async function firstWorker(dialect: "openai" | "anthropic", writes: number, after: boolean) {
  const { adapter, bodies } = await replay(dialect, turns());
  const store = new MortalStore(writes, after);
  const world = new World();
  const failed = await run(adapter, { store, world }).then(
    () => false,
    (error: unknown) => {
      if (error instanceof Died) return true;
      throw error;
    },
  );
  return failed ? { store, world, bodies } : null;
}

const messagesOf = (body: string | undefined): unknown[] => JSON.parse(body ?? "{}").messages ?? [];

describe.each(DIALECTS)("through %s", (dialect) => {
  it.each([
    ["before", false],
    ["after", true],
  ])(
    "a worker that dies %s any write is followed by one that ends the run",
    async (_name, after) => {
      let deaths = 0;
      const seen = new Set<string>();
      for (; ; deaths += 1) {
        const first = await firstWorker(dialect, deaths, after);
        if (first === null) break;
        const { store: old, world, bodies } = first;
        const answers = payloads(old, "answer").length;
        const written = new Map(world.writes);
        const store = old.takeOver();
        const next = await replay(dialect, [...turns().slice(answers), says(text("περίσσιο"))]);
        const { receipt } = await run(next.adapter, { store, world });
        const where = `death ${deaths} ${_name}`;
        expect(receipt, where).toMatchObject({
          terminal_state: "succeeded",
          outstanding_effects: [],
        });
        for (const [path, times] of world.writes) {
          expect(times, `${where}: ${path}`).toBe(1);
          // What the first worker had written is not written again by the second one.
          if (written.has(path)) expect(written.get(path)).toBe(1);
        }
        for (const effect of store.effects.values()) {
          expect(["confirmed", "reconciled"], where).toContain(effect.state);
        }
        // The conversation goes on letter by letter from what the first worker had sent.
        const sent = messagesOf(bodies.at(-1));
        if (next.bodies.length > 0 && bodies.length > 0) {
          expect(messagesOf(next.bodies[0]).slice(0, sent.length), where).toEqual(sent);
        }
        // The old worker, if it still lived, could write nothing more.
        const late = MemoryRunStore.prototype.append.call(old, { type: "status", payload: {} });
        await expect(late, where).rejects.toMatchObject({ code: "ERR_STALE_LEASE" });
        for (const line of lines(store)) seen.add(line);
        await closeReplays();
      }
      // Every event, dispatch and settling of the three turns. A message and its event are one write.
      expect(deaths).toBeGreaterThan(20);
      expect(seen).toContain("status reconciled running");
      expect(seen).toContain("tool_result edit false ERR_WORKER_LOST");
    },
  );
});

const repairs = (value: number) =>
  new FlagSet("*", [
    {
      ...defaultRows("2026-03-02T10:00:00.000Z").find(
        (row) => row.flag_id === "runtime.check_repair",
      ),
      value: { kind: "number", value },
    } as FeatureFlag,
  ]);

describe("the second worker", () => {
  const die = async (
    when: (event: NewEvent) => boolean,
    given: unknown[] = turns(),
    options: TaskOptions = {},
    dialect: "openai" | "anthropic" = "openai",
  ) => {
    const { adapter } = await replay(dialect, given);
    const store = new MemoryRunStore(contractOf());
    const world = new World();
    const death = new Died();
    await run(adapter, {
      ...options,
      store,
      world,
      observe: (written) => {
        if (written.kind === "event" && when(written.event)) throw death;
      },
    }).then(
      () => expect.unreachable(),
      (error: unknown) => expect(error).toBe(death),
    );
    return { store: store.takeOver(), world };
  };
  const at = (phase: string) => (event: NewEvent) => event.payload.phase === phase;
  /** Right before the request with this number, so all turns before it are whole. */
  const requestOf = (turn: number) => (event: NewEvent) =>
    at("request")(event) && event.payload.turn === turn;

  it("keeps the count of turns, of identical failures and of what was used", async () => {
    const missing = (id: string) => ({
      ...calls(call(id, "read"), args({ path: "λείπει.md" })),
      usage: { dialect: "openai", prompt_tokens: 10, completion_tokens: 5, cached_tokens: 0 },
    });
    let requests = 0;
    const third = (event: NewEvent) => at("request")(event) && ++requests === 3;
    const { store } = await die(third, [missing("a"), missing("b"), missing("c")]);
    const { adapter, server } = await replay("openai", [missing("c"), missing("d")]);
    const { receipt } = await run(adapter, { store });
    expect(receipt.state_reason).toBe("repeated_failure");
    expect(server.player.requests).toHaveLength(1);
    // The third request of the lost worker may have been answered. Nobody knows.
    expect(receipt.usage.output_tokens).toBeNull();
    expect(payloads(store, "request").map((event) => event.turn)).toEqual([1, 2, 3, 4]);
  });

  it("adds what the first one used to its own use", async () => {
    const used = (turn: object) => ({
      ...turn,
      usage: { dialect: "openai", prompt_tokens: 10, completion_tokens: 5, cached_tokens: 0 },
    });
    const { store, world } = await die(at("verifying"), turns().map(used));
    const { adapter } = await replay("openai", turns());
    const { receipt } = await run(adapter, { store, world });
    expect(receipt.usage).toMatchObject({ input_uncached_tokens: 30, output_tokens: 15 });
  });

  it("keeps the count of refused answers, of the same defect and of different ones", async () => {
    const cut = { chunks: [text("Μια μεγάλη")], finish: "length" };
    const other = (n: number) => calls(call(`c${n}`, `missing_${n}`), args({}));
    for (const [given, reason] of [
      [[cut, cut, cut], "repeated_failure"],
      [[1, 2, 3, 4, 5].map(other), "answers_refused"],
    ] as const) {
      const { store } = await die(requestOf(given.length), [...given]);
      const { adapter, server } = await replay("openai", [given.at(-1), given.at(-1)]);
      const { receipt } = await run(adapter, { store });
      expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: reason });
      expect(server.player.requests).toHaveLength(1);
    }
  });

  it("does not count refused answers from before a good one", async () => {
    const cut = { chunks: [text("Μια μεγάλη")], finish: "length" };
    const good = calls(call("r", "read"), args({ path: "note.md" }));
    const { store } = await die(requestOf(5), [cut, cut, good, cut]);
    const { adapter } = await replay("openai", [cut, says(text("Έτοιμο"))]);
    expect((await run(adapter, { store })).receipt.terminal_state).toBe("succeeded");
  });

  it("shares the ceiling of repeats with the first one", async () => {
    const failed = { chunks: [], finish: { error: { status: 429 } } };
    const good = calls(call("r", "read"), args({ path: "note.md" }));
    const settings = { sharedRetries: 2 };
    const { store } = await die(requestOf(3), [failed, good, failed, good], { settings });
    const { adapter, server } = await replay("openai", [failed, good]);
    const { receipt } = await run(adapter, { store, settings });
    expect(receipt.state_reason).toBe("provider_rate_limit");
    expect(server.player.requests).toHaveLength(1);
  });

  it("repairs a failed check only as often as the first one still could", async () => {
    const checks = {
      run: async (check: { check_id: string }) =>
        ({ check_id: check.check_id, outcome: "failed", detail: "όχι" }) as const,
    };
    const flags = repairs(1);
    const { store } = await die(requestOf(2), turns().slice(2), { checks, flags });
    const { adapter, server } = await replay("openai", [says(text("Α")), says(text("Β"))]);
    const again = { checks, flags: repairs(1) };
    const { receipt } = await run(adapter, { store, ...again });
    expect(receipt.state_reason).toBe("check_failed");
    expect(server.player.requests).toHaveLength(1);
  });

  it("keeps a known part of the use, also when an attempt used nothing", async () => {
    const use = (extra = {}) => ({
      dialect: "anthropic",
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 1,
      cache_creation_input_tokens: 7,
      ...extra,
    });
    const failed = { chunks: [], finish: { error: { status: 429 } } };
    const good = { ...calls(call("r", "read"), args({ path: "note.md" })), usage: use() };
    const { store } = await die(at("answer"), [failed, good], {}, "anthropic");
    const { adapter } = await replay("anthropic", [{ ...says(text("Έτοιμο")), usage: use() }]);
    const { receipt } = await run(adapter, { store });
    expect(receipt.usage).toMatchObject({ output_tokens: 10, cache_write_tokens: 14 });
  });

  it("has the results in the order of the calls, not in the order in which they came", async () => {
    const both = calls(...["r1", "r2"].flatMap((id) => [call(id, "read"), args({ path: id })]));
    const { adapter, server } = await replay("openai", [both, both]);
    const store = new MemoryRunStore(contractOf());
    const world = new World();
    let second = () => {};
    const secondDone = new Promise<void>((done) => {
      second = done;
    });
    world.acts.set("read", async ({ callId }) => {
      if (callId === "r1") await secondDone;
      return { ok: true, text: `από το ${callId}` };
    });
    const death = new Died();
    const first = run(adapter, {
      store,
      world,
      observe: ({ kind, ...written }) => {
        const event = kind === "event" ? (written as { event: NewEvent }).event : null;
        if (event?.type === "tool_result" && event.payload.call_id === "r2") second();
        if (event?.payload.phase === "request" && event.payload.turn === 2) throw death;
      },
    });
    await expect(first).rejects.toBe(death);
    expect(payloads(store, "tool_result").map((event) => event.call_id)).toEqual(["r2", "r1"]);
    const next = await replay("openai", [says(text("Έτοιμο"))]);
    await run(next.adapter, { store: store.takeOver(), world });
    const results = next.server.player.requests[0]?.request.messages.slice(-2);
    expect(results?.map((message) => message.text)).toEqual(["από το r1", "από το r2"]);
    expect(server.player.requests).toHaveLength(1);
  });

  it("does not ask the model again when only the checks were missing", async () => {
    const { store, world } = await die(at("verifying"));
    const { adapter, server } = await replay("openai", [says(text("δεν ζητήθηκε"))]);
    const { receipt, answer } = await run(adapter, { store, world });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(answer).toBe("Έτοιμο");
    expect(server.player.requests).toHaveLength(0);
  });

  it("ends the run when nobody can say what became of a change", async () => {
    const { store, world } = await die(
      (event) => event.type === "tool_start" && (event.effects?.length ?? 0) > 0,
    );
    world.probe = async () => "unknown";
    const { adapter, server } = await replay("openai", turns().slice(1));
    const { receipt } = await run(adapter, { store, world });
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "effect_unknown" });
    expect(receipt.outstanding_effects).toMatchObject([{ target: "a.md", state: "unknown" }]);
    expect(server.player.requests).toHaveLength(0);
  });

  it("ends the run while the first one still works, and the first one does not speak for it", async () => {
    const { adapter, server } = await replay("openai", turns());
    const store = new MemoryRunStore(contractOf());
    const world = new World();
    const ends: string[] = [];
    world.acts.set("edit", async (planned) => {
      world.acts.clear();
      const next = await replay("openai", turns().slice(1));
      const second = await run(next.adapter, { store: store.takeOver(), world });
      ends.push(second.receipt.terminal_state);
      return world.act(planned);
    });
    await expect(run(adapter, { store, world })).rejects.toMatchObject({
      code: "ERR_STALE_LEASE",
    });
    expect(ends).toEqual(["succeeded"]);
    expect(server.player.requests).toHaveLength(1);
  });

  it("asks again after an answer that was refused", async () => {
    const cut = { chunks: [text("Μισή")], finish: "length" };
    const { store } = await die(at("answer"), [cut]);
    const { adapter, server } = await replay("openai", [says(text("Ολόκληρη"))]);
    const { answer } = await run(adapter, { store });
    expect(answer).toBe("Ολόκληρη");
    expect(server.player.requests[0]?.request.messages.at(-1)?.role).toBe("user");
  });

  it("has nothing to do when the run has ended, and takes no other contract", async () => {
    const { adapter, server } = await replay("openai", turns());
    const { store, receipt } = await run(adapter);
    expect((await run(adapter, { store })).receipt).toEqual(receipt);
    expect(server.player.requests).toHaveLength(3);
    const other = new MemoryRunStore(contractOf({ goal: "Κάτι άλλο" }));
    await expect(run(adapter, { store: other })).rejects.toMatchObject({
      code: "ERR_CONTRACT_CHANGED",
    });
  });
});
