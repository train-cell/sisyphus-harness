/** Somebody reads along while an answer comes in, stops it, adds words once and lets the model answer again (plan 7.6). */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { StreamWatch } from "../../src/loop/ports.ts";
import { eachDeath, killWorkers } from "../support/deaths.ts";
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
import { closePlaces, closeTasks, Place, payloads, run } from "../support/task.ts";
import { RULE, Watch } from "../support/worker-extras.ts";

const SLOW = 300_000;

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(async () => {
  killWorkers();
  await closeTasks();
});

const done = says(text("Έτρεξα το τεστ και περνά."));
const read = (id: string) => calls(call(id, "read"), args({ path: "note.md" }));
const usersOf = (request: { messages: { role: string; text: string }[] } | undefined) =>
  request?.messages.filter(({ role }) => role === "user").map((message) => message.text) ?? [];

describe.each(DIALECTS)("an answer that somebody stops, through %s", (dialect) => {
  const claim = says(text("Όλα "), text("δουλεύουν"), text(" πια, "), text("δεν το έτρεξα."));

  it("is taken back, the words are added once, and the model answers again", async () => {
    const { adapter, server } = await replay(dialect, [claim, done]);
    const watch = new Watch("δουλεύουν");
    const { events, receipt, answer } = await run(adapter, { watch });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(answer).toBe("Έτρεξα το τεστ και περνά.");
    const [first, second] = server.player.requests.map(({ request }) => usersOf(request));
    expect(second).toEqual([...(first ?? []), RULE]);
    // The rule speaks to the model, and not the person.
    expect(payloads(events, "input").at(-1)).toMatchObject({ role: "program" });
    // What came before the stop is no part of the conversation.
    expect(JSON.stringify(server.player.requests[1])).not.toContain("δουλεύουν");
    expect(watch.pieces.map(({ delta }) => delta).join("")).not.toContain("δεν το έτρεξα");
    expect(payloads(events, "retry")).toMatchObject([
      { reason: "triggered_rule", rule: "τεστ-πρώτα", drop_text: true, wait_ms: 0, turn: 1 },
    ]);
    expect(payloads(events, "answer")).toHaveLength(1);
  });

  it("does not run a call that it stopped, and sees its arguments with the name of the tool", async () => {
    const edit = calls(
      call("e1", "write"),
      args('{"path":"note.md",'),
      args('"text":"σβήσε τα πάντα"}'),
    );
    const { adapter } = await replay(dialect, [edit, done]);
    const watch = new Watch("σβήσε");
    const { receipt, effects, at } = await run(adapter, { watch });
    expect(receipt.terminal_state).toBe("succeeded");
    expect([effects, at.text("note.md")]).toEqual([[], "παλιό κείμενο"]);
    const seen = watch.pieces.filter(({ kind }) => kind === "arguments");
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(({ tool }) => tool === "write")).toBe(true);
  });

  it("changes no byte of a run in which nothing is stopped", async () => {
    const turns = [read("r1"), says(text("Τη διάβασα."))];
    const plain = await replay(dialect, turns);
    await run(plain.adapter);
    const watched = await replay(dialect, turns);
    const watch = new Watch("κάτι που δεν λέει κανείς");
    const { events } = await run(watched.adapter, { watch });
    expect(watched.bodies).toEqual(plain.bodies);
    expect(watch.begun).toBe(2);
    expect(watch.pieces.filter(({ isEnd }) => isEnd).length).toBeGreaterThan(0);
    expect(payloads(events, "retry")).toEqual([]);
  });
});

describe("the limits of those stops", () => {
  /** stands in: a rule that wants to stop every answer, whatever the conversation says. */
  const always: StreamWatch = {
    begin: () => ({ see: () => ({ name: "πάντα", text: "Ξανά." }) }),
  };

  it("are kept for the whole run, and then the answer comes through", async () => {
    const turns = Array.from({ length: 8 }, () => done);
    const { adapter, bodies } = await replay("openai", turns);
    const { events, receipt } = await run(adapter, { watch: always });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(bodies).toHaveLength(4);
    expect(payloads(events, "retry")).toHaveLength(3);
  });

  it("are one with the limit of turns", async () => {
    const { adapter, bodies } = await replay("openai", [done, done, done]);
    const { receipt } = await run(adapter, {
      watch: always,
      contract: { caps: { max_turns: 2 } },
    });
    expect(receipt).toMatchObject({ state_reason: "turn_limit" });
    expect(bodies).toHaveLength(2);
  });

  it("count what a stopped answer has used", async () => {
    const watch = () => new Watch("Έτρεξα");
    const free = await run((await replay("openai", [done, done])).adapter, { watch: watch() });
    const [stop] = payloads(free.events, "retry") as { use: { tokens: number } }[];
    const tokens = stop?.use.tokens ?? 0;
    expect(tokens).toBeGreaterThan(0);
    // With room for this one answer only, nobody asks a second time.
    const { adapter, bodies } = await replay("openai", [done, done]);
    const { receipt } = await run(adapter, {
      watch: watch(),
      contract: { caps: { max_tokens: tokens } },
    });
    expect(receipt).toMatchObject({ state_reason: "token_limit" });
    expect(bodies).toHaveLength(1);
  });

  it("do not take from the repeats of a request that failed", async () => {
    const broken = { chunks: [], finish: { error: { status: 503 } } };
    const { adapter } = await replay("openai", [done, broken, broken, done]);
    const { receipt } = await run(adapter, {
      watch: new Watch("Έτρεξα"),
      settings: { sharedRetries: 2 },
    });
    expect(receipt.terminal_state).toBe("succeeded");
  });
});

it("an attempt that broke off leaves nothing in the head of the reader", async () => {
  const cut = { chunks: [text("Όλα δουλ")], finish: "cut" };
  const { adapter } = await replay("openai", [cut, says(text("εύουν οι έλεγχοι."))]);
  const { events, receipt } = await run(adapter, { watch: new Watch("δουλεύουν") });
  expect(receipt.terminal_state).toBe("succeeded");
  expect(payloads(events, "retry")).toMatchObject([{ reason: "answer_cut" }]);
});

it("nobody reads along while a tool changes something", async () => {
  const edit = calls(call("e1", "write"), args({ path: "a.md", text: "νέο" }));
  const { adapter } = await replay("openai", [edit, done]);
  const at = await Place.make();
  const log: string[] = [];
  // stands in: somebody who reads along and says when. The rules of the product are in `packages/context/test/rules`.
  const watch: StreamWatch = {
    begin: () => ({
      see: () => {
        if (log.at(-1) !== "seen") log.push("seen");
        return null;
      },
    }),
  };
  at.before.set("write", () => void log.push("the change begins"));
  at.after.set("write", () => void log.push(`it wrote ${at.text("a.md")}`));
  await at.run(adapter, { watch });
  expect(log).toEqual(["seen", "the change begins", "it wrote νέο", "seen"]);
});

it("a reader that breaks ends the run with its error and hides nothing", async () => {
  const { adapter } = await replay("openai", [done]);
  // stands in: a reader with a fault, which ours does not have.
  const watch: StreamWatch = {
    begin: () => ({
      see: () => {
        throw new Error("the reader is broken");
      },
    }),
  };
  await expect(run(adapter, { watch })).rejects.toThrow("the reader is broken");
});

it(
  "a worker that takes the run over at any point adds the words once",
  async () => {
    const claim = says(text("Όλα δουλεύουν πια."));
    const turns = [read("r1"), claim, done];
    const work = { turns: () => turns, extra: "watching" } as const;
    const deaths = await eachDeath(work, "after", async ({ where, events, at }) => {
      const answers = payloads(events, "answer").length;
      const stops = payloads(events, "retry").length;
      const left = turns.slice(answers + stops);
      const next = await replay("openai", [...left, done, done]);
      const { receipt } = await at.run(next.adapter, { watch: new Watch("δουλεύουν") });
      expect(receipt.terminal_state, where).toBe("succeeded");
      const last = next.server.player.requests.at(-1)?.request;
      if (last === undefined || !left.includes(claim)) return;
      expect(
        usersOf(last).filter((words) => words === RULE),
        where,
      ).toHaveLength(1);
    });
    expect(deaths).toBeGreaterThan(8);
  },
  SLOW,
);
