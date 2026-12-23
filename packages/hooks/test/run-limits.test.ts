/** What a run loses by a hook that is slow, lost or cannot read: nothing (plan H5). */
import { Cancelled, type Clock, MemoryRunStore } from "@harness/runtime";
import { afterEach, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays } from "../../runtime/test/support/replay.ts";
import { contractOf, payloads, START, TestClock, World } from "../../runtime/test/support/task.ts";
import { deaf, END, hooked, lost, whilePassing } from "./support/run.ts";
import { type Act, allow, type TestHook } from "./support/world.ts";

afterEach(closeReplays);

/** A clock whose timers go off one after the other, with time for everything that follows from each of them. */
class OneByOne implements Clock {
  #now = START;
  #timers: { readonly at: number; readonly act: () => void }[] = [];

  now(): number {
    return this.#now;
  }

  after(ms: number, act: () => void): () => void {
    const timer = { at: this.#now + ms, act };
    this.#timers.push(timer);
    return () => {
      this.#timers = this.#timers.filter((one) => one !== timer);
    };
  }

  sleep(ms: number): Promise<void> {
    return new Promise((done) => {
      this.after(ms, done);
    });
  }

  async until<T>(work: Promise<T>): Promise<T> {
    let isOver = false;
    const over = work.finally(() => {
      isOver = true;
    });
    while (!isOver) {
      await new Promise((done) => setTimeout(done, 20));
      const next = this.#timers.toSorted((a, b) => a.at - b.at)[0];
      if (next === undefined) continue;
      this.#timers = this.#timers.filter((one) => one !== next);
      this.#now = Math.max(this.#now, next.at);
      next.act();
    }
    return over;
  }
}

describe("words that no hook can read", () => {
  const texts = () => [["χαλασμένο 🦉".slice(0, -1), "π".repeat(1_000_001)]];
  const read = calls(call("r1", "read"), args({ path: "note.md" }));
  const words = (security: boolean) =>
    hooked([{ hook_id: "words", event: "UserPromptSubmit", security, act: allow }], {
      turns: [read, END],
      deps: {
        steering: (
          (left) => async () =>
            left.shift() ?? []
        )(texts()),
      },
    });

  it("reach the model when the hook is no guard, and the record has its failure", async () => {
    const { bodies, log, problems, store } = await words(false);
    expect(bodies.at(-1)).toContain("χαλασμένο");
    expect(bodies.at(-1)?.length).toBeGreaterThan(1_000_000);
    expect(payloads(store, "prompt_refused")).toEqual([]);
    const states = log.records.map(({ execution }) => execution.status);
    expect(states).toEqual(["ok", "invalid", "invalid"]);
    expect(problems).toHaveLength(2);
  });

  it("are refused by a guard", async () => {
    const { bodies, store } = await words(true);
    expect(bodies.at(-1)).not.toContain("χαλασμένο");
    expect(payloads(store, "prompt_refused")).toHaveLength(2);
  });
});

describe("a hook that does not end when it is told to", () => {
  const edit = calls(call("e1", "edit"), args({ path: "src/a.md", text: "α" }));

  it("costs a finished change nothing: it stays confirmed, also for a tool that nobody can look at", async () => {
    const { act, asked, end } = deaf();
    const clock = new TestClock();
    const world = new World();
    Object.defineProperty(world, "probe", { value: undefined });
    const stop = new AbortController();
    const hook: TestHook = { hook_id: "deaf", event: "PostToolUse", security: false, act };
    void asked.then(() => stop.abort(new Cancelled("user_pressed_stop")));
    const work = hooked([hook], {
      turns: [edit, END],
      deps: { clock, host: world, signal: stop.signal },
      hooks: { clock },
    });
    const { result, store, log } = await whilePassing(clock, 100, work);
    end();
    expect(world.files.get("src/a.md")).toBe("α");
    expect([...store.effects.values()]).toMatchObject([{ state: "confirmed" }]);
    expect(payloads(store, "tool_result")).toMatchObject([{ ok: true }]);
    expect(result.receipt).toMatchObject({
      state_reason: "user_pressed_stop",
      outstanding_effects: [],
    });
    expect(log.records).toMatchObject([{ execution: { hook_id: "deaf", status: "crash" } }]);
  });

  it.each(["SessionStart", "UserPromptSubmit"] as const)(
    "does not outlast the time of the run at %s",
    async (event) => {
      const { act, end } = deaf();
      const clock = new TestClock();
      const hook: TestHook = { hook_id: "deaf", event, security: false, act };
      const deadline = START + 14_000;
      const deadline_utc = new Date(deadline).toISOString();
      const work = hooked([hook], {
        contract: { deadline_utc },
        deps: { clock },
        hooks: { clock },
      });
      const { result, bodies } = await whilePassing(clock, 100, work);
      end();
      expect(bodies).toEqual([]);
      expect(result.refused).toBeNull();
      expect(result.receipt).toMatchObject({
        terminal_state: "budget_exhausted",
        state_reason: "deadline",
      });
      expect(clock.now()).toBeLessThan(deadline);
    },
  );

  it("does not outlast the time of the run while it looks at new words of the user", async () => {
    const { act, end } = deaf();
    const clock = new TestClock();
    const texts = [["πιο σύντομα"]];
    const slow: Act = (input) => (input.prompt === "πιο σύντομα" ? act(input) : allow());
    const hook: TestHook = {
      hook_id: "deaf",
      event: "UserPromptSubmit",
      security: false,
      act: slow,
    };
    const work = hooked([hook], {
      turns: [edit, END],
      contract: { caps: { max_wall_ms: 6_000 } },
      deps: { clock, steering: async () => texts.shift() ?? [] },
      hooks: { clock },
    });
    const { result } = await whilePassing(clock, 100, work);
    end();
    expect(result.receipt.state_reason).toBe("time_limit");
    expect(clock.now() - START).toBeLessThan(20_000);
  });

  it("sends no word to the model that its guard has not seen, when the time of the run is over", async () => {
    const clock = new OneByOne();
    const caps = { max_wall_ms: 6_000 };
    const obeys = (_start: unknown, signal: AbortSignal) =>
      new Promise<never>((_done, fail) => {
        signal.addEventListener("abort", () => fail(new Error("stopped")), { once: true });
      });
    const hook: TestHook = { hook_id: "obeys", event: "UserPromptSubmit", security: true };
    const work = hooked([hook], {
      contract: { caps },
      store: new MemoryRunStore(contractOf({ caps }), () => clock.now()),
      deps: { clock },
      hooks: { clock, runner: { run: obeys } },
    });
    const { result, bodies } = await clock.until(work);
    expect(bodies).toEqual([]);
    expect(result.refused).toBeNull();
    expect(result.receipt.state_reason).toBe("time_limit");
  });

  it("is waited for before the receipt, because its effect can still be open", async () => {
    const { store, act: lose } = lost();
    const { act, asked, end } = deaf();
    const clock = new TestClock();
    const stop = new AbortController();
    void asked.then(() => stop.abort(new Cancelled("user_pressed_stop")));
    const hook: TestHook = {
      hook_id: "deaf",
      event: "PostToolUse",
      security: false,
      act: async (input) => {
        await act(input);
        return lose(input);
      },
    };
    clock.after(4_000, end);
    const work = hooked([hook], {
      store,
      turns: [edit, END],
      deps: { clock, signal: stop.signal },
      hooks: { clock },
    });
    const { result } = await whilePassing(clock, 100, work);
    expect(result.receipt).toMatchObject({
      state_reason: "user_pressed_stop",
      outstanding_effects: [{ kind: "process_exec", state: "unknown" }],
    });
  });
});

describe("a tool whose effect nobody knows", () => {
  it("is looked at by the runtime, and a hook after it that cannot run changes nothing of that", async () => {
    const clock = new TestClock();
    const store = new MemoryRunStore(contractOf(), () => clock.now());
    const world = new World();
    world.acts.set("edit", async () => {
      world.files.set("src/a.md", "α");
      const effects = [{ kind: "process_exec", target: "src/a.md" }];
      const { effectIds } = await store.append({ type: "status", payload: {}, effects });
      await store.dispatch(effectIds[0] ?? "");
      await store.settle(effectIds[0] ?? "", "unknown");
      throw new Error("the sandbox did not end");
    });
    // The kernel starts nothing for a run with such an effect.
    const act = () => {
      throw new Error("the run waits until somebody has looked");
    };
    const hook: TestHook = { hook_id: "late", event: "PostToolUse", security: false, act };
    const edit = calls(call("e1", "edit"), args({ path: "src/a.md", text: "α" }));
    const { result, problems } = await hooked([hook], {
      store,
      turns: [edit, END],
      deps: { host: world },
    });
    expect(problems).toHaveLength(1);
    expect(result.receipt).toMatchObject({ terminal_state: "succeeded", outstanding_effects: [] });
  });
});
