/** A conversation that is not only what this run said: one from an earlier run, and one that was replaced on the way (H4, plan 7.6). */
import type { Message } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryRunStore } from "../../src/kernel/memory-store.ts";
import { mustBeWhole, wholeUpTo } from "../../src/loop/conversation.ts";
import type { ContextDoor, History } from "../../src/loop/ports.ts";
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
import { contractOf, lines, payloads, run, World } from "../support/task.ts";

afterEach(closeReplays);

const user = (content: string): Message => ({ role: "user", content, timestamp: 1 });
const system: Message = { role: "system", content: "πρώτες οδηγίες", timestamp: 1 };
const read = (id: string) => calls(call(id, "read"), args({ path: "note.md" }));
const done = says(text("Έτοιμο"));
const textsOf = (request: { messages: { role: string; text: string }[] } | undefined) =>
  request?.messages.map(({ role, text: words }) => `${role}: ${words}`) ?? [];

describe.each(DIALECTS)("a context that was replaced, through %s", (dialect) => {
  /** Before the second request it puts one short message in the place of everything before the last question. */
  const compact: ContextDoor = async ({ turn, messages }) => {
    if (turn !== 2) return null;
    const [first] = messages;
    return first === undefined ? null : [first, user("Σύνοψη: the note was read.")];
  };
  const turns = [read("r1"), read("r2"), done];

  it("is the one of this request and of all later ones", async () => {
    const { adapter, server } = await replay(dialect, turns);
    const { store, receipt } = await run(adapter, { context: compact });
    const [first, second, third] = server.player.requests.map(({ request }) => textsOf(request));
    expect(first?.join()).toContain("Διόρθωσε τη σημείωση");
    expect(second?.filter((line) => line.startsWith("user"))).toEqual([
      "user: Σύνοψη: the note was read.",
    ]);
    expect(third?.join()).not.toContain("Διόρθωσε τη σημείωση");
    expect(third?.join()).toContain("Σύνοψη: the note was read.");
    expect(third?.join()).toContain("παλιό κείμενο");
    expect(payloads(store, "context")).toHaveLength(1);
    expect(receipt.terminal_state).toBe("succeeded");
  });

  it("is also the one of a worker that takes the run over", async () => {
    let deaths = 0;
    for (; ; deaths += 1) {
      const old = new MortalStore(deaths, true);
      const first = await replay(dialect, turns);
      const isDead = await run(first.adapter, { store: old, context: compact }).then(
        () => false,
        (error: unknown) => {
          if (error instanceof Died) return true;
          throw error;
        },
      );
      if (!isDead) break;
      const wasReplaced = payloads(old, "context").length > 0;
      const answers = payloads(old, "answer").length;
      const next = await replay(dialect, [...turns.slice(answers), done, done]);
      await run(next.adapter, { store: old.takeOver(), context: async () => null });
      const last = next.server.player.requests.at(-1)?.request;
      if (last !== undefined) {
        const said = textsOf(last).join();
        expect(said.includes("Σύνοψη"), `death ${deaths}`).toBe(wasReplaced);
        expect(said.includes("Διόρθωσε τη σημείωση"), `death ${deaths}`).toBe(!wasReplaced);
      }
      await closeReplays();
    }
    expect(deaths).toBeGreaterThan(10);
  });
});

describe("a replaced context", () => {
  it.each<[string, ContextDoor]>([
    [
      "that no provider would take",
      async ({ messages }) => messages.filter(({ role }) => role !== "toolResult"),
    ],
    [
      "that could not be made",
      async () => {
        throw new Error("the model that writes summaries is gone");
      },
    ],
  ])("%s ends the run with a receipt, and nobody gets it", async (_name, door) => {
    const { adapter, bodies } = await replay("openai", [read("r1"), done]);
    const { receipt } = await run(adapter, {
      context: async (at) => (at.turn === 1 ? null : door(at)),
    });
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "context_failed" });
    expect(bodies).toHaveLength(1);
  });
});

describe("a run with a history", () => {
  const history: History = {
    entry: "entry-7",
    turn: 4,
    messages: [system, user("η πρώτη ερώτηση"), user("and a second one")],
  };

  it("goes on with it, under its own instructions, and says its goal after it", async () => {
    const { adapter, server } = await replay("openai", [done]);
    const { store } = await run(adapter, { history });
    const said = textsOf(server.player.requests[0]?.request);
    expect(said.filter((line) => line.startsWith("user"))).toEqual([
      "user: η πρώτη ερώτηση",
      "user: and a second one",
      "user: Διόρθωσε τη σημείωση και τρέξε τα tests.",
    ]);
    expect(said.join()).not.toContain("πρώτες οδηγίες");
    expect(payloads(store, "context")[0]?.follows).toEqual({ entry: "entry-7", turn: 4 });
    expect(lines(store).slice(0, 3)).toEqual([
      "status started running",
      "status context",
      "status input",
    ]);
  });

  it("has it once, wherever its first worker stopped", async () => {
    let deaths = 0;
    for (; ; deaths += 1) {
      const old = new MortalStore(deaths, deaths % 2 === 0);
      const world = new World();
      const first = await replay("openai", [read("r1"), done]);
      const isDead = await run(first.adapter, { store: old, world, history }).then(
        () => false,
        (error: unknown) => {
          if (error instanceof Died) return true;
          throw error;
        },
      );
      if (!isDead) break;
      const answers = payloads(old, "answer").length;
      const next = await replay("openai", [...[read("r1"), done].slice(answers), done, done]);
      const store = old.takeOver();
      await run(next.adapter, { store, world, history });
      const last = next.server.player.requests.at(-1)?.request;
      if (last !== undefined) {
        const words = textsOf(last).filter((line) => line.startsWith("user"));
        const goals = words.filter((line) => line.includes("Διόρθωσε"));
        const firsts = words.filter((line) => line.includes("η πρώτη ερώτηση"));
        expect([goals.length, firsts.length], `death ${deaths}`).toEqual([1, 1]);
      }
      expect(payloads(store, "context")).toHaveLength(1);
      await closeReplays();
    }
    expect(deaths).toBeGreaterThan(8);
  });
});

describe("a conversation up to a place in the middle", () => {
  const asks = (...ids: string[]) =>
    ({
      role: "assistant",
      content: ids.map((id) => ({ type: "toolCall", id, name: "read", arguments: {} })),
    }) as unknown as Message;
  const result = (id: string) =>
    ({ role: "toolResult", toolCallId: id, toolName: "read", content: [] }) as unknown as Message;

  it("has each result behind its call, in the order of the calls", () => {
    const whole = wholeUpTo([user("a"), asks("1", "2"), result("2"), result("1"), user("b")], 5);
    expect(whole).toEqual([user("a"), asks("1", "2"), result("1"), result("2"), user("b")]);
    mustBeWhole(whole);
  });

  it("says of a call without a result that it is not part of it", () => {
    const whole = wholeUpTo([user("a"), asks("1", "2"), result("2")], 5);
    expect(whole).toHaveLength(4);
    expect(whole[2]).toMatchObject({ toolCallId: "1", isError: true });
    expect(whole[3]).toEqual(result("2"));
    mustBeWhole(whole);
  });

  it.each([
    ["a call without a result", [asks("1"), user("b")]],
    ["a call at the end", [asks("1")]],
    ["a result without a call", [user("a"), result("1")]],
    ["the same result twice", [asks("1"), result("1"), result("1")]],
  ])("with %s cannot be used", (_name, messages) => {
    expect(() => mustBeWhole(messages)).toThrow(
      expect.objectContaining({ code: "ERR_CONTEXT_INVALID" }),
    );
  });
});

// The store in memory is the one that the other tests of the loop use, so it has to say the same as the kernel.
describe("the record in memory", () => {
  it("keeps the place that an event names", async () => {
    const store = new MemoryRunStore(contractOf());
    const follows = { entry: "entry-1", turn: 2 };
    await store.append({ type: "status", payload: { phase: "context" }, follows });
    expect(payloads(store, "context")[0]?.follows).toEqual(follows);
  });
});

it("the context door gets each message exactly as the record has it, so nobody keeps it twice", async () => {
  const given: string[][] = [];
  const { adapter } = await replay("openai", [read("r1"), read("λείπει"), done]);
  const { store } = await run(adapter, {
    context: async ({ messages }) => {
      given.push(messages.map((message) => JSON.stringify(message)));
      return null;
    },
  });
  const handles = store.events.flatMap(({ payload }) => (payload.message ?? []) as string[]);
  const kept = await Promise.all(handles.map((handle) => store.read([handle])));
  expect(given.at(-1)?.length).toBeGreaterThanOrEqual(6);
  for (const messages of given) for (const message of messages) expect(kept).toContain(message);
});
