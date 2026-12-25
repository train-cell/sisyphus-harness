/**
 * Going on with the run of a lost worker (plan H1). The first worker is a program that ends with SIGKILL at every single write, one
 * after the other, and a second one goes on from the record. No change is made twice, and the conversation stays the same.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { KernelRunStore } from "../../src/kernel/kernel-store.ts";
import { runTask } from "../../src/loop/run-task.ts";
import { dieAfter, eachDeath, killWorkers } from "../support/deaths.ts";
import { proxyTo } from "../support/kernel-proxy.ts";
import { takeOver } from "../support/kernel-run.ts";
import {
  args,
  call,
  calls,
  closeReplays,
  DIALECTS,
  type Replay,
  replay,
  says,
  text,
} from "../support/replay.ts";
import {
  closePlaces,
  closeTasks,
  lines,
  Place,
  payloads,
  run,
  sharedKernel,
} from "../support/task.ts";
import { repairsOf } from "../support/worker-extras.ts";

const SLOW = 300_000;

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(async () => {
  killWorkers();
  await closeTasks();
});

const turns = () => [
  calls(
    text("Κοιτάζω"),
    call("r1", "read"),
    args({ path: "note.md" }),
    call("w1", "write"),
    args({ path: "a.md", text: "πρώτο" }),
  ),
  calls(call("w2", "write"), args({ path: "b.md", text: "second" })),
  says(text("Έτοιμο")),
];

/** The conversations that a model was asked with. */
const asked = (server: Replay["server"]) =>
  server.player.requests.map(({ request }) => request.messages);

describe.each(DIALECTS)("through %s", (dialect) => {
  it.each(["before", "after"] as const)(
    "a worker that dies %s any write is followed by one that ends the run",
    async (when) => {
      const seen = new Set<string>();
      const deaths = await eachDeath({ dialect, turns }, when, async (death) => {
        const { where, first, events: before, at, grant } = death;
        const written = ["a.md", "b.md"].filter((name) => at.text(name) !== null);
        const answers = payloads(before, "answer").length;
        const next = await replay(dialect, [...turns().slice(answers), says(text("περίσσιο"))]);
        const { receipt, events, effects } = await at.run(next.adapter);
        expect(receipt, where).toMatchObject({
          ...{ terminal_state: "succeeded", outstanding_effects: [] },
        });
        // A file that is there is not written again. The tool would refuse it, and that would stand here.
        const codes = payloads(events, "tool_result").map(({ code }) => code);
        expect(codes, where).not.toContain("ERR_FILE_EXISTS");
        const starts = payloads(events, "tool_start").map(({ call_id }) => call_id);
        expect(new Set(starts).size, where).toBe(starts.length);
        for (const name of written) expect(at.text(name), where).not.toBe("");
        for (const { state } of effects)
          expect(["confirmed", "reconciled"], where).toContain(state);
        // The conversation goes on letter by letter from what the first worker had sent.
        const sent = asked(first).at(-1) ?? [];
        const [goesOn] = asked(next.server);
        if (goesOn !== undefined) expect(goesOn.slice(0, sent.length), where).toEqual(sent);
        for (const line of lines(events)) seen.add(line);
        // The old worker, if it still lived, could write nothing more.
        const { home } = await sharedKernel();
        const late = await KernelRunStore.connect({ appHome: home, grant });
        await expect(late.append({ type: "status", payload: {} }), where).rejects.toMatchObject({
          code: "ERR_STALE_LEASE",
        });
        await late.close();
      });
      // Every event, dispatch and settling of the three turns. A message and its event are one write.
      expect(deaths).toBeGreaterThan(20);
      expect(seen).toContain("status reconciled running");
      expect(seen).toContain("tool_result write false ERR_WORKER_LOST");
    },
    SLOW,
  );
});

describe("the second worker", () => {
  const usage = { dialect: "openai", prompt_tokens: 10, completion_tokens: 5, cached_tokens: 0 };
  const cut = { chunks: [text("Μια μεγάλη")], finish: "length" };
  const refused = { chunks: [], finish: { error: { status: 429 } } };
  const good = calls(call("r", "read"), args({ path: "note.md" }));

  it("keeps the count of turns, of identical failures and of what was used", async () => {
    const missing = (id: string) => ({
      ...calls(call(id, "read"), args({ path: "λείπει.md" })),
      usage,
    });
    const work = { turns: () => [missing("a"), missing("b"), missing("c")] };
    const { at } = await dieAfter(work, { phase: "request", turn: 3 });
    const { adapter, server } = await replay("openai", [missing("c"), missing("d")]);
    const { receipt, events } = await at.run(adapter);
    expect(receipt.state_reason).toBe("repeated_failure");
    expect(server.player.requests).toHaveLength(1);
    // The third request of the lost worker may have been answered. Nobody knows.
    expect(receipt.usage.output_tokens).toBeNull();
    expect(payloads(events, "request").map((event) => event.turn)).toEqual([1, 2, 3, 4]);
  });

  it("adds what the first one used to its own use", async () => {
    const work = { turns: () => turns().map((turn) => ({ ...turn, usage })) };
    const { at } = await dieAfter(work, { phase: "verifying" });
    const { adapter } = await replay("openai", turns());
    const { receipt } = await at.run(adapter);
    expect(receipt.usage).toMatchObject({ input_uncached_tokens: 30, output_tokens: 15 });
  });

  it("keeps the count of refused answers, of the same defect and of different ones", async () => {
    const other = (n: number) => calls(call(`c${n}`, `missing_${n}`), args({}));
    for (const [given, reason] of [
      [[cut, cut, cut], "repeated_failure"],
      [[1, 2, 3, 4, 5].map(other), "answers_refused"],
    ] as const) {
      const work = { turns: () => [...given] };
      const { at } = await dieAfter(work, { phase: "request", turn: given.length });
      const { adapter, server } = await replay("openai", [given.at(-1), given.at(-1)]);
      const { receipt } = await at.run(adapter);
      expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: reason });
      expect(server.player.requests).toHaveLength(1);
    }
  });

  it("does not count refused answers from before a good one", async () => {
    const work = { turns: () => [cut, cut, good, cut] };
    const { at } = await dieAfter(work, { phase: "request", turn: 5 });
    const { adapter } = await replay("openai", [cut, says(text("Έτοιμο"))]);
    expect((await at.run(adapter)).receipt.terminal_state).toBe("succeeded");
  });

  it("shares the ceiling of repeats with the first one", async () => {
    const settings = { sharedRetries: 2 };
    const work = { turns: () => [refused, good, refused, good], settings };
    const { at } = await dieAfter(work, { phase: "request", turn: 3 });
    const { adapter, server } = await replay("openai", [refused, good]);
    const { receipt } = await at.run(adapter, { settings });
    expect(receipt.state_reason).toBe("provider_rate_limit");
    expect(server.player.requests).toHaveLength(1);
  });

  it("repairs a failed check only as often as the first one still could", async () => {
    const [check] = (await Place.make()).contract.acceptance_checks;
    if (check === undefined) throw new Error("this contract has no check");
    const contract = { acceptance_checks: [{ ...check, target: "cat λείπει.md" }] };
    const work = { turns: () => turns().slice(2), contract, repairs: 1 };
    const { at } = await dieAfter(work, { phase: "request", turn: 2 });
    const { adapter, server } = await replay("openai", [says(text("Α")), says(text("Β"))]);
    const { receipt } = await at.run(adapter, { flags: repairsOf(1) });
    expect(receipt.state_reason).toBe("check_failed");
    expect(server.player.requests).toHaveLength(1);
  });

  it("keeps a known part of the use, also when an attempt used nothing", async () => {
    const use = {
      ...{ dialect: "anthropic", input_tokens: 10, output_tokens: 5 },
      ...{ cache_read_input_tokens: 1, cache_creation_input_tokens: 7 },
    };
    const work = {
      dialect: "anthropic" as const,
      turns: () => [refused, { ...good, usage: use }],
    };
    const { at } = await dieAfter(work, { phase: "answer" });
    const { adapter } = await replay("anthropic", [{ ...says(text("Έτοιμο")), usage: use }]);
    const { receipt } = await at.run(adapter);
    expect(receipt.usage).toMatchObject({ output_tokens: 10, cache_write_tokens: 14 });
  });

  it("has the results in the order of the calls, not in the order in which they came", async () => {
    const paths = { r1: "note.md", r2: "b.md" };
    const both = calls(
      ...Object.entries(paths).flatMap(([id, path]) => [call(id, "read"), args({ path })]),
    );
    const files = { "note.md": "από το r1", "b.md": "από το r2" };
    const work = { turns: () => [both, both], files, extra: "reversed" as const };
    const { at, events, first } = await dieAfter(work, { phase: "request", turn: 2 });
    expect(payloads(events, "tool_result").map((event) => event.call_id)).toEqual(["r2", "r1"]);
    const { adapter, server } = await replay("openai", [says(text("Έτοιμο"))]);
    await at.run(adapter);
    const results = server.player.requests[0]?.request.messages.slice(-2) ?? [];
    expect(results.map(({ text: words }) => /από το r\d/.exec(words)?.[0])).toEqual([
      "από το r1",
      "από το r2",
    ]);
    expect(first.player.requests).toHaveLength(1);
  });

  it("does not ask the model again when only the checks were missing", async () => {
    const { at } = await dieAfter({ turns }, { phase: "verifying" });
    const { adapter, server } = await replay("openai", [says(text("δεν ζητήθηκε"))]);
    const { receipt, answer } = await at.run(adapter);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(answer).toBe("Έτοιμο");
    expect(server.player.requests).toHaveLength(0);
  });

  it("ends the run when nobody can say what became of a change", async () => {
    const change = () => turns().slice(1);
    const { at } = await dieAfter({ turns: change }, { type: "tool_start" });
    // Another program made the file meanwhile, and it is not what the lost worker wanted to write.
    writeFileSync(join(at.root, "b.md"), "κάποιου άλλου");
    const { adapter, server } = await replay("openai", change());
    const { receipt } = await at.run(adapter);
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "effect_unknown" });
    expect(receipt.outstanding_effects).toMatchObject([{ target: "b.md", state: "unknown" }]);
    expect(server.player.requests).toHaveLength(0);
  });

  it("ends the run while the first one still works, and the first one does not speak for it", async () => {
    const { adapter, server } = await replay("openai", turns());
    const { home, grant } = await Place.submit();
    // The first one loses the kernel, and both of them live.
    const way = await proxyTo(home.home);
    const at = await Place.hold({ ...home, home: way.home }, grant);
    const ends: string[] = [];
    at.before.set("write", async () => {
      await way.cut();
      const second = await Place.hold(home, await takeOver(home.system, at.runId));
      const next = await replay("openai", turns().slice(1));
      ends.push((await second.run(next.adapter)).receipt.terminal_state);
      await way.mend();
    });
    await expect(at.run(adapter)).rejects.toMatchObject({ code: expect.stringMatching(/^ERR_/) });
    expect(ends).toEqual(["succeeded"]);
    expect(server.player.requests).toHaveLength(1);
    // The change of the first one was not made any more, and that of the second one was.
    expect([at.text("a.md"), at.text("b.md")]).toEqual([null, "second"]);
  });

  it("asks again after an answer that was refused", async () => {
    const half = { chunks: [text("Μισή")], finish: "length" };
    const { at } = await dieAfter({ turns: () => [half] }, { phase: "answer" });
    const { adapter, server } = await replay("openai", [says(text("Ολόκληρη"))]);
    const { answer } = await at.run(adapter);
    expect(answer).toBe("Ολόκληρη");
    expect(server.player.requests[0]?.request.messages.at(-1)?.role).toBe("user");
  });

  it("has nothing to do when the run has ended, and takes no other contract", async () => {
    const { adapter, server } = await replay("openai", turns());
    const { at, receipt } = await run(adapter);
    expect((await at.run(adapter)).receipt).toEqual(receipt);
    expect(server.player.requests).toHaveLength(3);
    const other = await Place.make();
    const { host, tools: gate, store } = other;
    const deps = {
      provider: adapter,
      modelId: "replay-model",
      systemPrompt: "-",
      host,
      gate,
      store,
    };
    await expect(runTask({ ...other.contract, goal: "Κάτι άλλο" }, deps)).rejects.toMatchObject({
      code: "ERR_CONTRACT_CHANGED",
    });
  });
});
