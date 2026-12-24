/** Shorter outputs: what the model reads of them, what happens when nobody can shorten them, and what speaks against a filter. */
import type { PlannedCall, ToolHost, ToolOutcome } from "@harness/runtime";
import { describe, expect, it } from "vitest";
import {
  type FilterKernel,
  OutputFilters,
  type ShortOutput,
  withFilters,
  withFilterWatch,
} from "../../src/background/filters.ts";
import { MemoryEvidence } from "../../src/evidence/store.ts";
import { ContextFlags } from "../../src/flags.ts";
import { contractOf } from "../support/contract.ts";
import { flagRow } from "../support/session.ts";

const SHA = "ab".repeat(32);
const SHORT: ShortOutput = {
  format: "pytest",
  text: "FAILED tests/test_a.py::test_μνήμη",
  is_whole: false,
  lines: 4_012,
  shown: 2,
  left_out: [
    { what: "passed tests", count: 4_000 },
    { what: "lines", count: 10 },
  ],
};
type Answer = unknown | Error;

/** Filters over a kernel that gives these answers, the last one for ever. */
function filtersWith(...answers: Answer[]) {
  const asked: unknown[] = [];
  const notes: string[] = [];
  const events: unknown[] = [];
  const flags = new ContextFlags("*", [flagRow("context.output_filters", true)]);
  const kernel: FilterKernel = async (params) => {
    asked.push(params);
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const filters = new OutputFilters({
    kernel,
    runId: "run-1",
    flags,
    note: (text) => notes.push(text),
    record: async (payload) => void events.push(payload),
  });
  return { filters, asked, notes, events, flags };
}
const refusal = (code: string) => Object.assign(new Error(`refused with ${code}`), { code });
const stored = { sha256: SHA, bytes: 90_000 };

describe("a shorter output", () => {
  it("says what it is, what is missing and where all of it is", async () => {
    const { filters, asked, flags } = filtersWith(SHORT);
    const text = await filters.shorten(stored, 8_000);
    expect(text).toBe(
      `[pytest: 2 of 4012 lines. Left out: 4000 passed tests, 10 lines. All of it: read evidence://${SHA}]\nFAILED tests/test_a.py::test_μνήμη`,
    );
    expect(asked).toEqual([{ run_id: "run-1", sha256: SHA, room: expect.any(Number) }]);
    expect(flags.uses()).toEqual({ "context.output_filters": 1 });
  });

  it("keeps the room, also with its first line", async () => {
    const { filters, asked } = filtersWith(SHORT);
    await filters.shorten(stored, 8_000);
    const [{ room }] = asked as [{ room: number }];
    const many = Array.from({ length: 40 }, () => ({ what: "x".repeat(500), count: 1e9 }));
    const full = { ...SHORT, text: "λ".repeat(room / 2), left_out: many };
    const text = (await filtersWith(full).filters.shorten(stored, 8_000)) ?? "";
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(8_000);
    expect(text.split("\n")[0]).toContain(`evidence://${SHA}]`);
  });

  it("has no word around it when nothing is missing, and counts as no use of the filter", async () => {
    const { filters, flags } = filtersWith({ ...SHORT, is_whole: true, left_out: [], text: "όλα" });
    expect(await filters.shorten(stored, 8_000)).toBe("όλα");
    expect(flags.uses()).toEqual({});
  });

  it("is not taken when its first line costs what it saves, and that is no failure", async () => {
    const lines = "a line of the output\n".repeat(110);
    const bytes = Buffer.byteLength(lines) + 250;
    const { filters, notes, asked, flags } = filtersWith({ ...SHORT, text: lines });
    // Everything fits, so the model would read all of it, and nobody has to ask for the rest.
    for (let at = 0; at < 4; at += 1)
      expect(await filters.shorten({ sha256: SHA, bytes }, 8_000)).toBeNull();
    expect(asked).toHaveLength(4);
    expect(notes).toEqual([]);
    expect(flags.uses()).toEqual({});
    // Where it does not fit, something has to go anyway.
    expect(await filters.shorten({ sha256: SHA, bytes }, bytes - 1)).toContain("pytest");
  });

  it("names its handle also when it fits, if a terminal hides a part of it", async () => {
    // Whoever cuts an output without a filter drops what was written over, and says nothing.
    const text = "10:01:01 INFO όλα καλά\n".repeat(100);
    const left_out = [{ what: "texts that a terminal does not show", count: 1 }];
    const { filters } = filtersWith({ ...SHORT, format: "log", text, left_out });
    const bytes = Buffer.byteLength(text) + 60;
    const shown = await filters.shorten({ sha256: SHA, bytes }, 8_000);
    expect(shown).toContain("Left out: 1 texts that a terminal does not show. All of it: read evi");
    expect(shown).toContain(text);
  });

  it("is not asked for where a filter could not do anything", async () => {
    const { filters, asked } = filtersWith(SHORT);
    expect(await filters.shorten({ sha256: SHA, bytes: 1_500 }, 8_000)).toBeNull();
    expect(await filters.shorten(stored, 600)).toBeNull();
    expect(asked).toEqual([]);
  });
});

describe("a filter that fails", () => {
  it.each([
    ["a kernel that refuses", refusal("ERR_COUNT_UNAVAILABLE")],
    ["an answer that is none", null],
    ["an answer with a hole", { ...SHORT, text: undefined }],
    ["an empty text of something", { ...SHORT, text: "  \n" }],
    ["an answer that is longer than the output", { ...SHORT, text: "x".repeat(90_001) }],
  ])("leaves the output to whoever cuts it: %s", async (_name, answer) => {
    const { filters, notes, flags } = filtersWith(answer, SHORT);
    expect(await filters.shorten(stored, 100_000)).toBeNull();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("its beginning and its end are shown");
    expect(flags.uses()).toEqual({});
    // One output says nothing about the next one.
    expect(await filters.shorten(stored, 100_000)).toContain("pytest");
  });

  it("is said once, and a kernel that does not know the method is not asked again", async () => {
    const { filters, notes, asked } = filtersWith(refusal("ERR_UNKNOWN_METHOD"));
    for (let at = 0; at < 3; at += 1) expect(await filters.shorten(stored, 8_000)).toBeNull();
    expect(asked).toHaveLength(1);
    expect(notes).toEqual([expect.stringContaining("this kernel cannot shorten outputs")]);
  });

  it("three times in a row is not asked any more in this run", async () => {
    const { filters, notes, asked } = filtersWith(refusal("ERR_COUNT_UNAVAILABLE"));
    for (let at = 0; at < 9; at += 1) expect(await filters.shorten(stored, 8_000)).toBeNull();
    expect(asked).toHaveLength(3);
    expect(notes).toHaveLength(2);
  });
});

const planned = (values: object, name = "read"): PlannedCall => ({
  turn: 1,
  callId: "c1",
  contract: contractOf(),
  tool: { name, description: "", parameters: {}, toolClass: "read", changes: false },
  values: values as PlannedCall["values"],
  plan: { summary: name, effects: [] },
});
const hostWith = (outcome: ToolOutcome): ToolHost => ({
  tools: [],
  plan: async () => ({ summary: "", effects: [] }),
  run: async () => outcome,
});
const quiet = new AbortController().signal;

describe("a model that wants to see what a filter has left out", () => {
  const ask = { path: `evidence://${SHA}`, from: 13 };

  it("again and again is evidence against the filter", async () => {
    const { filters, events } = filtersWith(SHORT);
    await filters.shorten(stored, 8_000);
    const host = withFilterWatch(hostWith({ ok: true, text: "x" }), filters);
    await host.run(planned(ask), quiet);
    // Once is what the handle is for.
    expect(events).toEqual([]);
    await host.run(planned(ask), quiet);
    expect(events).toEqual([
      {
        phase: "filter_asked",
        filter: "pytest",
        asked: 2,
        outputs: 1,
        evidence: `evidence://${SHA}`,
        lines: 4_012,
        shown: 2,
      },
    ]);
    // The numbers grow, the record does not grow with each page.
    for (let at = 0; at < 14; at += 1) await host.run(planned(ask), quiet);
    expect(events.map((event) => (event as { asked: number }).asked)).toEqual([2, 4, 8, 16]);
  });

  it("counts for the filter, over all of its outputs and through any tool", async () => {
    const { filters, events } = filtersWith(SHORT, { ...SHORT, format: "go" }, SHORT);
    const shas = ["11", "22", "33"].map((pair) => pair.repeat(32));
    for (const sha256 of shas) await filters.shorten({ ...stored, sha256 }, 8_000);
    const host = withFilterWatch(hostWith({ ok: true, text: "x" }), filters);
    await host.run(planned({ path: `evidence://${shas[0]}` }), quiet);
    await host.run(planned({ path: `evidence://${shas[1]}` }), quiet);
    await host.run(planned({ path: `evidence://${"44".repeat(32)}` }), quiet);
    expect(events).toEqual([]);
    const script = { script: `await read({ path: "evidence://${shas[2]}" })` };
    await host.run(planned(script, "code"), quiet);
    expect(events).toMatchObject([{ filter: "pytest", asked: 2, outputs: 2 }]);
  });

  it("does not count what it could not read, and a record that fails breaks no call", async () => {
    const { filters, events } = filtersWith(SHORT);
    await filters.shorten(stored, 8_000);
    const failing = withFilterWatch(hostWith({ ok: false, text: "x" }), filters);
    for (let at = 0; at < 4; at += 1) await failing.run(planned(ask), quiet);
    expect(events).toEqual([]);
    const broken = new OutputFilters({
      kernel: async () => SHORT,
      runId: "run-1",
      flags: ContextFlags.allOff(),
      note: () => {},
      record: async () => {
        throw new Error("the disk is full");
      },
    });
    await broken.shorten(stored, 8_000);
    const host = withFilterWatch(hostWith({ ok: true, text: "x" }), broken);
    for (let at = 0; at < 2; at += 1) expect((await host.run(planned(ask), quiet)).text).toBe("x");
  });
});

describe("the long output of any other tool", () => {
  const long = Array.from({ length: 3_000 }, (_, at) => `γραμμή ${at} 🐑`).join("\n");

  it("is kept whole behind one handle and shown short", async () => {
    const { filters, asked } = filtersWith(SHORT);
    const evidence = new MemoryEvidence();
    const host = withFilters({
      host: hostWith({ ok: false, code: "ERR_X", text: long }),
      filters,
      evidence,
      maxBytes: 8_000,
    });
    const outcome = await host.run(planned({}, "server_tool"), quiet);
    expect(outcome).toMatchObject({ ok: false, code: "ERR_X" });
    const [handle] = outcome.text.match(/evidence:\/\/[0-9a-f]{64}/) ?? [];
    expect(await evidence.read(contractOf().project.project_id, handle ?? "")).toBe(long);
    expect(asked).toMatchObject([{ sha256: handle?.slice("evidence://".length) }]);
  });

  it("stays as it is when it fits, when it has no single handle and when the filter fails", async () => {
    const evidence = new MemoryEvidence();
    const seen = async (text: string, ...answers: Answer[]) => {
      const { filters, asked } = filtersWith(...answers);
      const host = withFilters({
        host: hostWith({ ok: true, text }),
        filters,
        evidence,
        maxBytes: 8_000,
      });
      return { text: (await host.run(planned({}), quiet)).text, asked: asked.length };
    };
    expect(await seen("short", SHORT)).toEqual({ text: "short", asked: 0 });
    const huge = "λ".repeat(600_000);
    expect(await seen(huge, SHORT)).toEqual({ text: huge, asked: 0 });
    expect(await seen(long, refusal("ERR_LOCKED"))).toEqual({ text: long, asked: 1 });
  });
});
