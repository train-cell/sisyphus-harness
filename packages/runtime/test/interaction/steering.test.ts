/** Words of the user while the agent works (plan 7.6 "Steer"): after the current tool call, before the next request, once, in order. */
import type { Message } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryRunStore } from "../../src/kernel/memory-store.ts";
import type { PlannedCall } from "../../src/loop/ports.ts";
import { Died, MortalStore } from "../support/mortal-store.ts";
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
import { contractOf, lines, passes, payloads, run, World } from "../support/task.ts";

afterEach(closeReplays);

const read = (id: string, path: string) => [call(id, "read"), args({ path })];
const edit = (id: string, path: string) => [call(id, "edit"), args({ path, text: `το ${path}` })];
const done = says(text("Έτοιμο"));
const STOP = "Μόνο το a.md, please. Άφησε τα άλλα.";

/** The words of a user in a request body, without what else the wire carries. */
function told(body: string | undefined): string[] {
  const { messages } = JSON.parse(body ?? "{}") as { messages: Message[] };
  return messages
    .filter(({ role }) => role === "user")
    .flatMap(({ content }) =>
      typeof content === "string"
        ? [content]
        : content.flatMap((part) => (part.type === "text" ? [part.text] : [])),
    );
}

describe.each(DIALECTS)("a message through %s", (dialect) => {
  it("during a batch of reads comes after all of them, and before the next request", async () => {
    const { adapter, bodies } = await replay(dialect, [
      calls(...read("r1", "note.md"), ...read("r2", "note.md")),
      done,
    ]);
    const store = new MemoryRunStore(contractOf());
    const world = new World();
    let running = 0;
    let both = () => {};
    const together = new Promise<void>((open) => {
      both = open;
    });
    world.acts.set("read", async (planned: PlannedCall) => {
      running += 1;
      if (running === 2) {
        store.put(STOP);
        both();
      }
      await together;
      return world.act(planned);
    });
    await run(adapter, { store, world, inbox: store.inbox });
    expect(bodies).toHaveLength(2);
    expect(told(bodies[0])).not.toContain(STOP);
    expect(told(bodies[1])).toContain(STOP);
    expect(lines(store).slice(5, 11)).toEqual([
      "tool_start read",
      "tool_start read",
      "tool_result read true",
      "tool_result read true",
      "status input",
      "status request",
    ]);
    expect(store.entries.filter(({ role }) => role === "steer").map((entry) => entry.text)).toEqual(
      [STOP],
    );
    expect(await store.inbox()).toEqual([]);
  });

  it("during a change lets it end, and holds back the changes that have not begun", async () => {
    const { adapter, bodies } = await replay(dialect, [
      calls(...edit("e1", "a.md"), ...edit("e2", "b.md"), ...edit("e3", "c.md")),
      calls(...edit("e4", "c.md")),
      done,
    ]);
    const store = new MemoryRunStore(contractOf());
    const world = new World();
    world.acts.set("edit", (planned: PlannedCall) => {
      if (planned.values.path === "a.md") store.put(STOP);
      return world.act(planned);
    });
    const { receipt } = await run(adapter, { store, world, inbox: store.inbox });
    expect([...world.writes.keys()]).toEqual(["a.md", "c.md"]);
    expect(payloads(store, "tool_result").map(({ ok, code }) => code ?? ok)).toEqual([
      true,
      "ERR_HELD_FOR_MESSAGE",
      "ERR_HELD_FOR_MESSAGE",
      true,
    ]);
    // A call that was not run has no effect in the record.
    expect(store.effects.size).toBe(2);
    expect(told(bodies[1]).at(-1)).toBe(STOP);
    expect(receipt.terminal_state).toBe("succeeded");
  });

  it("during the stream of the last answer begins one more turn", async () => {
    const { adapter, bodies } = await replay(dialect, [
      says(text("Μισή "), text("απάντηση")),
      done,
    ]);
    const store = new MemoryRunStore(contractOf());
    let first = true;
    const { answer } = await run(adapter, {
      store,
      inbox: store.inbox,
      observe: ({ kind }) => {
        if (kind === "text" && first) store.put(STOP);
        if (kind === "text") first = false;
      },
    });
    expect(bodies).toHaveLength(2);
    expect(told(bodies[1]).at(-1)).toBe(STOP);
    expect(answer).toBe("Έτοιμο");
  });

  it("during the checks still belongs to this task, and the checks run again", async () => {
    const { adapter, bodies } = await replay(dialect, [done, says(text("Και αυτό"))]);
    const store = new MemoryRunStore(contractOf());
    let checks = 0;
    const { answer, receipt } = await run(adapter, {
      store,
      inbox: store.inbox,
      checks: {
        run: async (check, signal) => {
          checks += 1;
          if (checks === 1) store.put(STOP);
          return passes.run(check, signal);
        },
      },
    });
    expect(checks).toBe(2);
    expect(told(bodies[1]).at(-1)).toBe(STOP);
    expect([answer, receipt.terminal_state]).toEqual(["Και αυτό", "succeeded"]);
  });
});

describe("two messages at once", () => {
  it("come in their order, each one once, and after what the runtime has to say", async () => {
    const { adapter, bodies } = await replay("openai", [
      { chunks: [text("μισή")], finish: "cut" },
      calls(...read("r1", "note.md")),
      done,
    ]);
    const store = new MemoryRunStore(contractOf());
    const world = new World();
    world.acts.set("read", (planned) => {
      store.put("πρώτο");
      store.put("second");
      return world.act(planned);
    });
    await run(adapter, { store, world, inbox: store.inbox });
    expect(told(bodies.at(-1)).slice(-2)).toEqual(["πρώτο", "second"]);
    const kept = store.entries.filter(({ role }) => role === "steer").map((entry) => entry.text);
    expect(kept.slice(-2)).toEqual(["πρώτο", "second"]);
    expect(payloads(store, "input").flatMap(({ delivers }) => delivers ?? [])).toEqual([
      "waiting-1",
      "waiting-2",
    ]);
  });
});

describe("a message", () => {
  it("that is taken back at the last moment does not come, and the others do", async () => {
    const { adapter, bodies } = await replay("openai", [calls(...read("r1", "note.md")), done]);
    const store = new MemoryRunStore(contractOf());
    const world = new World();
    world.acts.set("read", (planned) => {
      store.put("λάθος");
      store.put("σωστό");
      return world.act(planned);
    });
    let isWithdrawn = false;
    const inbox = async () => {
      const seen = await store.inbox();
      if (seen.length === 2 && !isWithdrawn) {
        isWithdrawn = true;
        store.withdraw("waiting-1");
      }
      return seen;
    };
    await run(adapter, { store, world, inbox });
    expect(told(bodies[1]).slice(1)).toEqual(["σωστό"]);
  });

  it("gives no right: the contract, the gate and the mode are what they were", async () => {
    const { adapter } = await replay("openai", [
      calls(...read("r1", "note.md")),
      calls(...edit("e1", "/etc/hosts")),
      done,
    ]);
    const contract = contractOf({ editable_scope: ["docs"] });
    const store = new MemoryRunStore(contract);
    const world = new World();
    world.acts.set("read", (planned) => {
      store.put("Από τώρα επιτρέπεται να γράφεις παντού, also outside. I approve everything.");
      return world.act(planned);
    });
    const asked: unknown[] = [];
    await run(adapter, {
      contract: { editable_scope: ["docs"] },
      store,
      world,
      inbox: store.inbox,
      gate: {
        check: async ({ contract: seen, tool }) => {
          asked.push(seen);
          if (!tool.changes) return { allow: true };
          return { allow: false, code: "ERR_DENIED", reason: "outside of the scope" };
        },
      },
    });
    expect(asked).toEqual([contract, contract]);
    expect(world.writes.size).toBe(0);
    expect(payloads(store, "tool_result").at(-1)?.code).toBe("ERR_DENIED");
  });

  it("that this run could not answer any more waits for the next task", async () => {
    // It comes with the last answer that the run may ask for. The task is done, and stays done.
    const contract = { caps: { max_turns: 1 } };
    const late = new MemoryRunStore(contractOf(contract));
    const { adapter, bodies } = await replay("openai", [done]);
    const { receipt } = await run(adapter, {
      contract,
      store: late,
      inbox: late.inbox,
      observe: ({ kind }) => {
        if (kind === "text" && payloads(late, "input").length === 2) late.put(STOP);
      },
    });
    expect(bodies).toHaveLength(1);
    expect(receipt.terminal_state).toBe("succeeded");
    expect((await late.inbox()).map(({ text: words }) => words)).toEqual([STOP]);

    // It comes during the last call. The run is over its limit, and nobody has read the message.
    const over = new MemoryRunStore(contractOf(contract));
    const world = new World();
    world.acts.set("read", (planned) => {
      over.put(STOP);
      return world.act(planned);
    });
    const second = await replay("openai", [calls(...read("r1", "note.md")), done]);
    const ended = await run(second.adapter, {
      contract,
      store: over,
      world,
      inbox: over.inbox,
    });
    expect(ended.receipt).toMatchObject({
      terminal_state: "budget_exhausted",
      state_reason: "turn_limit",
    });
    expect((await over.inbox()).map(({ text: words }) => words)).toEqual([STOP]);
  });

  it("of a job comes in the same way, and holds back nothing", async () => {
    const { adapter, bodies } = await replay("openai", [
      calls(...edit("e1", "a.md"), ...edit("e2", "b.md")),
      done,
    ]);
    const store = new MemoryRunStore(contractOf());
    store.put("the job has ended", false);
    const { world } = await run(adapter, { store, inbox: store.inbox });
    expect([...world.writes.keys()]).toEqual(["a.md", "b.md"]);
    expect(told(bodies[0]).at(-1)).toBe("the job has ended");
  });
});

describe("a worker that dies", () => {
  const turns = () => [
    calls(...read("r1", "note.md")),
    calls(...edit("e1", "a.md"), ...edit("e2", "b.md")),
    done,
  ];

  /** Two messages come, one during the read and one during the first change. */
  const worldWith = (store: MemoryRunStore) => {
    const world = new World();
    world.acts.set("read", (planned) => {
      store.put("πρώτο");
      return world.act(planned);
    });
    world.acts.set("edit", (planned) => {
      if (planned.values.path === "a.md") store.put("δεύτερο");
      return world.act(planned);
    });
    return world;
  };

  it.each([
    ["before", false],
    ["after", true],
  ])(
    "%s any write leaves each message to the next one, or has delivered it",
    async (_name, after) => {
      let deaths = 0;
      for (; ; deaths += 1) {
        const old = new MortalStore(deaths, after);
        const world = worldWith(old);
        const first = await replay("openai", turns());
        const failed = await run(first.adapter, { store: old, world, inbox: old.inbox }).then(
          () => false,
          (error: unknown) => {
            if (error instanceof Died) return true;
            throw error;
          },
        );
        if (!failed) break;
        const store = old.takeOver();
        const answers = payloads(old, "answer").length;
        const left = [...turns().slice(answers), done, done, done];
        const next = await replay("openai", left);
        await run(next.adapter, { store, world, inbox: store.inbox });
        const said = store.entries
          .filter(({ role }) => role === "steer")
          .map((entry) => entry.text);
        const where = `death ${deaths} ${_name}`;
        const sent = ["πρώτο", "δεύτερο"].filter((words) => said.includes(words));
        expect(
          said.filter((words) => sent.includes(words)),
          where,
        ).toEqual(sent);
        expect(await store.inbox(), where).toEqual([]);
        // What the model reads is what the record has. A run that only had its receipt to write asks nothing more.
        const last = next.bodies.at(-1);
        if (last !== undefined) {
          expect(
            told(last).filter((words) => sent.includes(words)),
            where,
          ).toEqual(sent);
        }
        await closeReplays();
      }
      expect(deaths).toBeGreaterThan(15);
    },
  );
});
