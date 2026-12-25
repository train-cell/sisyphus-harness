/** Three identical failures end the loop (plan 7.1 step 7, H4 step 5). */
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { callKey, failureKey, Repeats, refusedCallKey, steady } from "../../src/loop/repeats.ts";
import { args, call, calls, closeReplays, replay, says, text } from "../support/replay.ts";
import { closePlaces, closeTasks, Place, payloads, run } from "../support/task.ts";

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

const read = (id: string, path = "λείπει.md") => calls(call(id, "read"), args({ path }));
/** The tests of a project. What they say comes from the file `say`, and they fail as long as it is there. */
const TESTS = "cat say; test ! -e say";
const tests = (id: string) => calls(call(id, "bash"), args({ command: TESTS }));
const done = says(text("Έτοιμο"));

/** A project whose tests say something else each time. */
async function saying(words: (time: number) => string | null): Promise<Place> {
  const at = await Place.make({ files: { "note.md": "κείμενο" } });
  let times = 0;
  at.before.set("bash", () => {
    times += 1;
    const next = words(times);
    if (next === null) rmSync(join(at.root, "say"), { force: true });
    else writeFileSync(join(at.root, "say"), next);
  });
  return at;
}

describe("a run", () => {
  it("ends after the third identical failure, and is told after the second to do something else", async () => {
    const { adapter, server } = await replay("openai", [read("a"), read("b"), read("c"), done]);
    const { receipt, events } = await run(adapter);
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "repeated_failure" });
    const failed = payloads(events, "tool_result").map(({ code }) => code);
    expect(failed).toEqual(["ERR_FILE_MISSING", "ERR_FILE_MISSING", "ERR_FILE_MISSING"]);
    const told = server.player.requests.map((r) => r.request.messages.at(-1)?.text);
    expect(told[1]).not.toContain("Do something different");
    expect(told[2]).toContain("Do something different");
    expect(told).toHaveLength(3);
  });

  it("goes on when the arguments, or the error, are others", async () => {
    const { adapter } = await replay("openai", [
      read("a"),
      read("b", "x.md"),
      read("c", "y.md"),
      read("d"),
      done,
    ]);
    expect((await run(adapter)).receipt.terminal_state).toBe("succeeded");
    const again = await replay("openai", [tests("a"), tests("b"), tests("c"), done]);
    const at = await saying((time) => `${time} tests failed`);
    const { receipt, events } = await at.run(again.adapter);
    expect(payloads(events, "tool_result").map(({ ok }) => ok)).toEqual([false, false, false]);
    expect(receipt.terminal_state).toBe("succeeded");
  });

  it("counts an error as the same when only its times and addresses differ", async () => {
    const { adapter } = await replay("openai", [tests("a"), tests("b"), tests("c"), done]);
    const at = await saying(
      (n) => `Χρονικό όριο: 0x7f${n}a at 2026-03-01T10:00:0${n}Z after ${n}.5 s`,
    );
    expect((await at.run(adapter)).receipt.state_reason).toBe("repeated_failure");
  });

  it("counts other work in between, but starts again after the call has worked", async () => {
    const edit = (id: string, path: string) =>
      calls(call(id, "write"), args({ path, text: "νέο" }));
    const between = await replay("openai", [read("a"), edit("b", "x.md"), read("c"), read("d")]);
    expect((await run(between.adapter)).receipt.state_reason).toBe("repeated_failure");
    const worked = await replay("openai", [
      read("a"),
      read("b"),
      edit("c", "λείπει.md"),
      read("d"),
      edit("e", "x.md"),
      done,
    ]);
    expect((await run(worked.adapter)).receipt.terminal_state).toBe("succeeded");
  });

  it("starts from zero after the call has worked, for the count and for the advice", async () => {
    const ids = ["a", "b", "c", "d", "e"];
    const { adapter, server } = await replay("openai", [...ids.map((id) => tests(id)), done]);
    const at = await saying((time) => (time === 3 ? null : "x"));
    expect((await at.run(adapter)).receipt.terminal_state).toBe("succeeded");
    const told = server.player.requests.slice(1).map((r) => r.request.messages.at(-1)?.text);
    expect(told.map((what) => what?.includes("Do something different"))).toEqual([
      false,
      true,
      false,
      false,
      true,
    ]);
  });

  it.each([
    [
      "arguments that do not fit",
      ['{"path":"a","x":1}', '{ "path" : "a", "x": 1 }', '{"x":1,"path":"a"}'],
    ],
    ["broken arguments", ['{"path":"a",}', '{ "path": "a", }', '{"path":"a",\n}']],
  ])("counts %s as the same, whatever the spaces and the order of the keys", async (_name, raw) => {
    const other = read("g", "note.md");
    const turns = raw.flatMap((value, n) => [calls(call(`x${n}`, "read"), args(value)), other]);
    const { adapter, server } = await replay("openai", [...turns, done]);
    const { receipt } = await run(adapter);
    expect(receipt.state_reason).toBe("repeated_failure");
    expect(server.player.requests).toHaveLength(5);
  });

  it("does not count refused calls together that say different things", async () => {
    const other = read("g", "note.md");
    const raw = ['{"path":"a b",}', '{"path":"ab",}', '{"path":"a","x":1}', '{"path":"a","x":2}'];
    const turns = raw.flatMap((value, n) => [calls(call(`x${n}`, "read"), args(value)), other]);
    const { adapter } = await replay("openai", [...turns, done]);
    expect((await run(adapter)).receipt.terminal_state).toBe("succeeded");
  });

  it("does not count the same call three times in one answer as three", async () => {
    const three = calls(...["a", "b", "c"].flatMap((id) => read(id).chunks));
    const { adapter } = await replay("openai", [three, done]);
    expect((await run(adapter)).receipt.terminal_state).toBe("succeeded");
  });
});

describe("what is identical", () => {
  it("does not depend on the order of the keys or the form of an accent", () => {
    const composed = { path: "\u03ac.md", line: 1 };
    const decomposed = { line: 1, path: "\u03b1\u0301.md" };
    expect(callKey("read", composed)).toBe(callKey("read", decomposed));
    expect(callKey("read", composed)).not.toBe(callKey("edit", composed));
    expect(callKey("read", { path: "a" })).not.toBe(callKey("read", { path: "α" }));
  });

  it("is found in a moment, also for a broken call with a million spaces", () => {
    const refused = (raw: string) => ({ id: "c", name: "read", raw, values: {}, defect: null });
    const long = `{"path":${" ".repeat(1 << 20)}`;
    expect(refusedCallKey(refused(long))).toBe(refusedCallKey(refused('{"path":')));
    expect(refusedCallKey(refused(`${long}x`))).not.toBe(refusedCallKey(refused(long)));
  });

  it("does not depend on times, durations, addresses and process numbers", () => {
    const one = "2026-03-02T10:00:00.123Z FAIL test_σημείωση (0.52 s) at 0x7ffe12 pid 41";
    const two = "2026-03-02 11:30:59 FAIL test_σημείωση (1.2 s)  at 0xabc123 pid 99";
    expect(steady(one)).toBe(steady(two));
    expect(steady("3 failed, 2 passed")).not.toBe(steady("2 failed, 3 passed"));
    expect(steady("line 12")).not.toBe(steady("line 13"));
    const key = callKey("test", {});
    expect(failureKey(key, "ERR_A", one)).not.toBe(failureKey(key, "ERR_B", one));
  });

  it("a success forgets only the failures of its own call", () => {
    const repeats = new Repeats();
    repeats.failed("a", "a1", 1);
    repeats.failed("b", "b1", 1);
    repeats.worked("a");
    expect([repeats.failed("a", "a1", 2), repeats.failed("b", "b1", 2)]).toEqual([1, 2]);
  });
});
