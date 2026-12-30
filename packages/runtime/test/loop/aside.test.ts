/** A question of the program to the model of the run, beside the conversation (plan §7.3, §8.5): what it costs, and what becomes of the run. */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { Room } from "../../../orchestrator/src/crew/room.ts";
import type { Line } from "../../src/loop/run-task.ts";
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
import { ASIDE_WORDS, asksAside } from "../support/worker-extras.ts";

const SLOW = 300_000;

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(async () => {
  killWorkers();
  await closeTasks();
});

const usage = (prompt_tokens: number, completion_tokens: number) => ({
  dialect: "openai",
  ...{ prompt_tokens, completion_tokens, cached_tokens: 0 },
});
const reads = { ...calls(call("r", "read"), args({ path: "note.md" })), usage: usage(100, 10) };
const done = { ...says(text("Έτοιμο")), usage: usage(200, 20) };
/** What the model says to the question, whenever it comes. */
const answers = (turn: object) => ({ ...turn, when: { system_contains: ASIDE_WORDS } });
const line = answers({ ...says(text("Μια ανάγνωση.")), usage: usage(1_000, 7) });

describe.each(DIALECTS)("a question beside the conversation, through %s", (dialect) => {
  it("goes out once, with its own words and no tool, and nothing of it is in the conversation", async () => {
    const said: string[] = [];
    // Each dialect counts in its own words, and this test counts nothing.
    const turns = [line, reads, done].map((turn) => ({ ...turn, usage: undefined }));
    const { adapter, server, bodies } = await replay(dialect, turns);
    const { receipt } = await run(adapter, { context: asksAside(said) });
    expect(said).toEqual(["Μια ανάγνωση."]);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(bodies).toHaveLength(3);
    const [first, asked, last] = bodies.map((body) => JSON.parse(body) as { tools?: unknown[] });
    expect([first?.tools?.length, last?.tools?.length].every((count) => Number(count) > 0)).toBe(
      true,
    );
    expect(asked?.tools ?? []).toEqual([]);
    expect(server.player.requests[1]?.request.messages.map(({ role }) => role)).toEqual([
      "system",
      "user",
    ]);
    expect(bodies[2]).not.toContain("Μια ανάγνωση");
    expect(bodies[2]).not.toContain(ASIDE_WORDS);
  });
});

describe("what a question costs", () => {
  it("counts for the receipt, for the record of the run and for the budget of the owner", async () => {
    const { adapter } = await replay("openai", [line, reads, done]);
    const at = await Place.make();
    const before = (await at.usedAt("local-replay")).settled_tokens;
    const { receipt, events } = await at.run(adapter, { context: asksAside([]) });
    expect(receipt.usage).toMatchObject({ input_uncached_tokens: 1_300, output_tokens: 37 });
    const [aside] = payloads(events, "aside");
    expect(aside?.use).toMatchObject({ tokens: 1_007 });
    expect((await at.usedAt("local-replay")).settled_tokens - before).toBe(1_337);
  });

  it("is taken beside the request that is on its way, each with a number of its own", async () => {
    const said: string[] = [];
    const { adapter } = await replay("openai", [line, reads, done]);
    const at = await Place.make();
    const { receipt } = await at.run(adapter, { context: asksAside(said, false) });
    expect([receipt.terminal_state, said]).toEqual(["succeeded", ["Μια ανάγνωση."]]);
    expect(receipt.usage.output_tokens).toBe(37);
  });

  it("waits in the line of the model like every other request, and gives its place back", async () => {
    const room = new Room(1);
    let [inside, most, entered] = [0, 0, 0];
    // watches: the real line of a model that takes one request at a time.
    const one: Line = {
      enter: async (signal) => {
        const leave = await room.enter(signal);
        entered += 1;
        inside += 1;
        most = Math.max(most, inside);
        let isOut = false;
        return () => {
          leave();
          if (!isOut) inside -= 1;
          isOut = true;
        };
      },
    };
    const { adapter } = await replay("openai", [line, reads, done]);
    const { receipt } = await run(adapter, { context: asksAside([], false), line: one });
    expect(receipt.terminal_state).toBe("succeeded");
    expect([entered, most, inside]).toEqual([3, 1, 0]);
  });
});

describe("a question without an answer", () => {
  const refuses = (status: number) => ({ chunks: [], finish: { error: { status } } });
  it.each<[string, object, string]>([
    ["that the provider refuses", refuses(400), "ERR_ASIDE_BROKEN"],
    ["for which the provider has no time", refuses(529), "ERR_ASIDE_BROKEN"],
    ["that is cut", { ...says(text("Μια ανά")), finish: "length" }, "ERR_ASIDE_BROKEN"],
    ["that breaks off", { ...says(text("Μια ανά")), finish: "cut" }, "ERR_ASIDE_BROKEN"],
    [
      "that wants to call something",
      calls(call("x", "write"), args({ path: "x.md", text: "x" })),
      "ERR_ASIDE_BROKEN",
    ],
  ])("%s is asked no second time, and the run goes on", async (_what, turn, code) => {
    const said: string[] = [];
    const { adapter, bodies } = await replay("openai", [answers(turn), reads, done]);
    const { receipt, at } = await run(adapter, { context: asksAside(said) });
    expect([said, receipt.terminal_state, bodies.length]).toEqual([[code], "succeeded", 3]);
    expect(at.text("x.md")).toBeNull();
  });

  it("is not even sent when a limit of the run leaves nothing for it", async () => {
    const said: string[] = [];
    const { adapter, bodies } = await replay("openai", [reads, done]);
    const caps = { max_tokens: 6_000 };
    // The answer may have as many tokens as the whole limit, so only less than that is left after the first request.
    const settings = { maxOutputTokens: 1_000 };
    const at = await Place.make({ contract: { caps } });
    const context = asksAside(said);
    const words = "α".repeat(12_000);
    const { receipt } = await at.run(adapter, {
      settings,
      context: (given) =>
        context({ ...given, ask: ({ system }, stop) => given.ask({ system, user: words }, stop) }),
    });
    expect(said).toEqual(["ERR_BUDGET_EXHAUSTED"]);
    expect([receipt.terminal_state, bodies.length]).toEqual(["succeeded", 2]);
  });

  it("ends with the run, and what it can have used at most is in the record before the receipt", async () => {
    const said: string[] = [];
    let isAsked = () => {};
    const comes = new Promise<void>((done) => {
      isAsked = done;
    });
    const slow = answers({ ...says(text("Μια ανάγνωση.", 50_000)) });
    const { adapter } = await replay(
      "openai",
      [slow, reads, done],
      {},
      {
        // stands in: a model that never comes to its first word, until somebody hangs up.
        sleep: (ms, signal) =>
          ms < 50_000
            ? Promise.resolve()
            : new Promise((_, no) => {
                isAsked();
                signal?.addEventListener("abort", () => no(signal.reason), { once: true });
              }),
      },
    );
    const { receipt, events } = await run(adapter, {
      context: async (given) => {
        await asksAside(said, false)(given);
        if (given.turn === 2) await comes;
        return null;
      },
    });
    expect(said).toEqual(["ERR_ASIDE_DROPPED"]);
    expect(receipt.terminal_state).toBe("succeeded");
    // Nobody knows what it has used, so the sum of the run is not known either.
    expect(receipt.usage.output_tokens).toBeNull();
    expect(payloads(events, "aside")).toMatchObject([{ use: { usage: { output_tokens: null } } }]);
  });
});

describe("a worker that is lost around a question", () => {
  it(
    "is followed by one that has counted it",
    async () => {
      const turns = () => [line, reads, done];
      let between = 0;
      const deaths = await eachDeath({ turns, extra: "asks" }, "after", async (death) => {
        const { where, events: before, at } = death;
        const [asked, ended] = [payloads(before, "aside_asked"), payloads(before, "aside")];
        if (asked.length > ended.length) between += 1;
        const left = turns().slice(1 + payloads(before, "answer").length);
        const next = await replay("openai", [line, ...left, done]);
        const { receipt, events } = await at.run(next.adapter, { context: asksAside([]) });
        expect(receipt.terminal_state, where).toBe("succeeded");
        const isKnown = !events.some(({ payload }) => JSON.stringify(payload).includes("null}"));
        if (asked.length === 0 && isKnown) return;
        // One that nobody has heard of again makes the sum of the run unknown, as an unfinished request does.
        if (asked.length > ended.length) expect(receipt.usage.output_tokens, where).toBeNull();
      });
      expect(deaths).toBeGreaterThan(10);
      expect(between).toBeGreaterThan(0);
    },
    SLOW,
  );
});
