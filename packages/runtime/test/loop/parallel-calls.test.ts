/**
 * Calls of one answer that run at the same time (plan 7.2, 8.1 `parallelism`, H4 step 4): the order of the answers, a change
 * that waits, the limit, a question for permission in the middle, a cancel, a call that hangs and a budget that ends the run.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { shortDigest } from "../../../tools/src/files/edit-format.ts";
import { sha256Of } from "../../../tools/src/files/text-file.ts";
import { DEFAULT_LIMITS } from "../../../tools/src/tool.ts";
import { toolOf } from "../../../tools/test/support/parts.ts";
import type { ToolGate } from "../../src/loop/ports.ts";
import { args, call, calls, closeReplays, replay, says, text } from "../support/replay.ts";
import { closePlaces, closeTasks, lines, Place, payloads, type RunEvent } from "../support/task.ts";

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

const read = (id: string, path: string) => [call(id, "read"), args({ path })];
const write = (id: string, path: string, value: string, old: string) => [
  call(id, "write"),
  args({ path, text: value, digest: shortDigest(sha256Of(old)) }),
];
const done = says(text("Έτοιμο"));
const wait = (ms: number) => new Promise((next) => setTimeout(next, ms));
/** The start and the result of each call, in the order of the record. */
const steps = (events: readonly RunEvent[]) =>
  events
    .filter(({ event_type }) => event_type.startsWith("tool_"))
    .map(({ event_type, payload }) => `${event_type.slice(5)} ${payload.call_id}`);
/** The last `n` messages that the model was sent with its second request: the results, in the order of the answer. */
const told = (
  server: { player: { requests: { request: { messages: { text?: string }[] } }[] } },
  n: number,
) =>
  (server.player.requests[1]?.request.messages.slice(-n) ?? []).map(
    (message) => message.text ?? "",
  );

describe("calls of one answer at the same time", () => {
  it("the results go back to the model in the order it asked, though they end in another order", async () => {
    const { adapter, server } = await replay("openai", [
      calls(...read("r1", "a.md"), ...read("r2", "b.md")),
      done,
    ]);
    const at = await Place.make({ files: { "note.md": "", "a.md": "το α", "b.md": "το β" } });
    // watches: the first read is slow, so the second one ends first.
    at.before.set("read", async (planned) => {
      if (planned.values.path === "a.md") await wait(80);
    });
    const { events } = await at.run(adapter);
    // The starts are not in a fixed order; the results are, for the model, and the slow one ends last in the record.
    expect(steps(events).slice(0, 2).sort()).toEqual(["start r1", "start r2"]);
    expect(steps(events).slice(2)).toEqual(["result r2", "result r1"]);
    expect(told(server, 2)).toEqual([
      expect.stringContaining("το α"),
      expect.stringContaining("το β"),
    ]);
  });

  it("a change waits for every call before it, also for a slow read", async () => {
    const { adapter } = await replay("openai", [
      calls(...read("r1", "a.md"), ...read("r2", "b.md"), ...write("w1", "note.md", "νέο", "")),
      done,
    ]);
    const at = await Place.make({ files: { "note.md": "", "a.md": "το α", "b.md": "το β" } });
    at.before.set("read", async (planned) => {
      if (planned.values.path === "a.md") await wait(80);
    });
    const { events } = await at.run(adapter);
    const all = steps(events);
    expect(all.indexOf("start w1")).toBeGreaterThan(all.indexOf("result r1"));
    expect(all.indexOf("start w1")).toBeGreaterThan(all.indexOf("result r2"));
    expect(at.text("note.md")).toBe("νέο");
  });

  it("a read after a change waits for the change, and sees what it wrote", async () => {
    const { adapter, server } = await replay("openai", [
      // A write over a file with lines goes on only after all of them were read, so the same answer reads it first.
      calls(
        ...read("r0", "a.md"),
        ...read("r1", "b.md"),
        ...write("w1", "a.md", "πρώτο", "το α"),
        ...read("r2", "a.md"),
      ),
      done,
    ]);
    const at = await Place.make({ files: { "note.md": "", "a.md": "το α", "b.md": "το β" } });
    at.before.set("write", async () => {
      await wait(80);
    });
    const { events } = await at.run(adapter);
    const all = steps(events);
    expect(all.indexOf("start r2")).toBeGreaterThan(all.indexOf("result w1"));
    expect(told(server, 4)).toEqual([
      expect.stringContaining("το α"),
      expect.stringContaining("το β"),
      expect.stringContaining("a.md is written"),
      expect.stringContaining("πρώτο"),
    ]);
  });

  it("with the limit 1 one call runs at a time, reads included", async () => {
    const many = ["a.md", "b.md", "c.md"].flatMap((path, n) => read(`r${n}`, path));
    const { adapter } = await replay("openai", [calls(...many), done]);
    const at = await Place.make({ files: { "note.md": "", "a.md": "", "b.md": "", "c.md": "" } });
    let now = 0;
    let most = 0;
    at.before.set("read", async () => {
      now += 1;
      most = Math.max(most, now);
      await wait(20);
    });
    at.after.set("read", () => {
      now -= 1;
    });
    const { events } = await at.run(adapter, { settings: { parallelism: 1 } });
    expect(payloads(events, "tool_result")).toHaveLength(3);
    expect(most).toBe(1);
    expect(steps(events)).toEqual([
      "start r0",
      "result r0",
      "start r1",
      "result r1",
      "start r2",
      "result r2",
    ]);
  });

  it("a question for permission holds back only its own call, and a change waits for its answer", async () => {
    const { adapter } = await replay("openai", [
      calls(...read("r1", "a.md"), ...read("r2", "b.md"), ...write("w1", "note.md", "νέο", "")),
      done,
    ]);
    const at = await Place.make({ files: { "note.md": "", "a.md": "το α", "b.md": "το β" } });
    // watches: the real gate, but the answer about the first read comes late.
    const gate: ToolGate = {
      check: async (planned, signal) => {
        if (planned.callId === "r1") await wait(150);
        return at.tools.check(planned, signal);
      },
    };
    const { events } = await at.run(adapter, { gate, settings: { parallelism: 2 } });
    const all = steps(events);
    expect(all.indexOf("result r2")).toBeLessThan(all.indexOf("result r1"));
    expect(all.indexOf("start w1")).toBeGreaterThan(all.indexOf("result r1"));
    expect(at.text("note.md")).toBe("νέο");
  });

  it("a cancel while calls run: the calls that have not begun are answered, and none begins after it", async () => {
    const { adapter, server } = await replay("openai", [
      calls(...read("r1", "a.md"), ...read("r2", "b.md"), ...read("r3", "c.md")),
      done,
    ]);
    const at = await Place.make({
      files: { "note.md": "", "a.md": "το α", "b.md": "το β", "c.md": "το γ" },
    });
    const stop = new AbortController();
    at.before.set("read", async () => {
      await wait(60);
    });
    const ran = await at.run(adapter, {
      signal: stop.signal,
      settings: { parallelism: 2 },
      observe: (written) => {
        if (written.kind === "event" && written.event.type === "tool_start") stop.abort();
      },
    });
    expect(await at.receipt()).toMatchObject({ terminal_state: "cancelled" });
    expect(steps(ran.events)).not.toContain("start r3");
    expect(payloads(ran.events, "tool_result").map(({ call_id }) => call_id)).toEqual([
      "r1",
      "r2",
      "r3",
    ]);
    expect(server.player.requests).toHaveLength(1);
  });

  it("a read that hangs does not hold back the others, and the run ends with a receipt", async () => {
    const { adapter } = await replay("openai", [
      calls(...read("r1", "a.md"), ...read("r2", "b.md"), ...write("w1", "note.md", "νέο", "")),
      done,
    ]);
    const at = await Place.make({ files: { "note.md": "", "a.md": "το α", "b.md": "το β" } });
    const stop = new AbortController();
    // stands in: a read that never answers. It gives up when the run is stopped and its grace is over.
    at.before.set("read", (planned, signal) => {
      if (planned.values.path !== "a.md") return;
      signal.addEventListener("abort", () => setImmediate(() => at.clock.pass(5_000)));
      return new Promise<never>(() => {});
    });
    const ran = await at.run(adapter, {
      signal: stop.signal,
      observe: (written) => {
        if (written.kind === "event" && written.event.type === "tool_result") {
          if (written.event.payload.call_id === "r2") stop.abort();
        }
      },
    });
    expect(await at.receipt()).toMatchObject({ terminal_state: "cancelled" });
    expect(payloads(ran.events, "tool_result").map(({ call_id }) => call_id)).toEqual([
      "r2",
      "r1",
      "w1",
    ]);
    expect(at.text("note.md")).toBe("");
  });

  it("a tool that hangs ends at its own time limit, and the calls beside it and after it go on", async () => {
    const { adapter, server } = await replay("openai", [
      calls(
        call("s1", "stuck"),
        args({ text: "x" }),
        ...read("r1", "a.md"),
        ...write("w1", "note.md", "νέο", ""),
      ),
      done,
    ]);
    // stands in: a tool of a stranger whose work never ends and does not hear the stop. Its time limit is the pipeline's own, made short.
    const stuck = toolOf("stuck", {
      limits: { ...DEFAULT_LIMITS, timeoutMs: 200 },
      prepare: async () => ({
        summary: "stuck",
        effects: [],
        run: () => new Promise<never>(() => {}),
      }),
    });
    const at = await Place.make({
      files: { "note.md": "", "a.md": "το α" },
      more: [stuck],
      contract: { tool_classes: ["read", "write", "shell", "mcp"] },
    });
    const { events, receipt } = await at.run(adapter);
    expect(receipt.terminal_state).toBe("succeeded");
    // In the record the results are in the order they ended. The work ignores the stop, so the pipeline gives up on it
    // after its grace, and says so.
    expect(
      payloads(events, "tool_result").map(({ call_id, code }) => [call_id, code ?? null]),
    ).toEqual([
      ["r1", null],
      ["s1", "ERR_NOT_STOPPED"],
      ["w1", null],
    ]);
    expect(at.text("note.md")).toBe("νέο");
    expect(server.player.requests).toHaveLength(2);
  });

  it("when the budget of the run ends while calls run, the calls that have not begun do not begin", async () => {
    const { adapter, server } = await replay("openai", [
      calls(...read("r1", "a.md"), ...read("r2", "b.md"), ...read("r3", "c.md")),
      done,
    ]);
    const at = await Place.make({
      files: { "note.md": "", "a.md": "το α", "b.md": "το β", "c.md": "το γ" },
      contract: { caps: { max_wall_ms: 5_000 } },
    });
    // watches: the first read uses up the time that the run has.
    at.before.set("read", async (planned) => {
      if (planned.values.path === "a.md") at.clock.pass(10_000);
      await wait(20);
    });
    const { events, receipt } = await at.run(adapter, { settings: { parallelism: 2 } });
    expect(receipt.terminal_state).toBe("budget_exhausted");
    expect(steps(events)).not.toContain("start r3");
    // The record has them in the order they ended, and each one has its result.
    expect(
      payloads(events, "tool_result")
        .map(({ call_id }) => call_id)
        .sort(),
    ).toEqual(["r1", "r2", "r3"]);
    expect(lines(events).at(-1)).toMatch(/^error /);
    expect(server.player.requests).toHaveLength(1);
  });
});
