/**
 * Shorter outputs over the real kernel: what the model reads of them, what happens when nobody can shorten them, and what speaks
 * against a filter. The outputs lie in the store of the kernel, and it shortens them by itself.
 */
import { readFileSync } from "node:fs";
import { KernelClient } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { proxyTo } from "../../../runtime/test/support/kernel-proxy.ts";
import { ALL_OFF } from "../../../tools/src/settings.ts";
import {
  closeKernelWorlds,
  type KernelWorld,
  kernelWorld,
} from "../../../tools/test/support/kernel-world.ts";
import { toolOf } from "../../../tools/test/support/parts.ts";
import {
  type FilterKernel,
  OutputFilters,
  type ShortOutput,
  withFilters,
  withFilterWatch,
} from "../../src/background/filters.ts";
import { KernelEvidence, PIECE_BYTES } from "../../src/evidence/store.ts";
import { ContextFlags } from "../../src/flags.ts";
import { flagRow } from "../support/session.ts";

const long = Array.from({ length: 3_000 }, (_, at) => `γραμμή ${at} 🐑`).join("\n");
const huge = "λ".repeat(600_000);
/** stands in: the tool of a server of somebody else, which says what it is asked to say. */
const SAYS = toolOf("server_tool", {
  prepare: async (values) => ({
    summary: "server_tool",
    effects: [],
    run: async () => {
      const text = { long, huge }[String(values.text)] ?? String(values.text);
      return values.fails === true ? { ok: false, code: "ERR_X", text } : { ok: true, text };
    },
  }),
  parameters: {
    type: "object",
    properties: { text: { type: "string" }, fails: { type: "boolean" } },
  },
});

let at: KernelWorld;
let evidence: KernelEvidence;
beforeAll(async () => {
  at = await kernelWorld({ "note.md": "x" }, {}, { more: [SAYS], settings: ALL_OFF });
  await at.begin();
  evidence = new KernelEvidence(at.system);
});
afterAll(closeKernelWorlds);

const SAMPLES = new URL("../../../../crates/harness-tokenizer/tests/filters/", import.meta.url);
/** A real output of pytest, and one of 4,000 checks. */
const PYTEST = readFileSync(new URL("pytest-v.txt", SAMPLES), "utf8");
const MANY = [
  "============================= test session starts ==============================",
  "collected 4001 items",
  "",
  ...Array.from(
    { length: 4_000 },
    (_, one) => `tests/test_${one % 9}.py::test_${one} PASSED [ 50%]`,
  ),
  "tests/test_a.py::test_μνήμη FAILED [100%]",
  "",
  "=================================== FAILURES ===================================",
  "__________________________________ test_μνήμη __________________________________",
  "",
  "    def test_μνήμη():",
  ">       assert 1249 == 1250",
  "E       assert 1249 == 1250",
  "",
  "tests/test_a.py:42: AssertionError",
  "=========================== short test summary info ============================",
  "FAILED tests/test_a.py::test_μνήμη - assert 1249 == 1250",
  "======================== 1 failed, 4000 passed in 3.21s ========================",
].join("\n");

/** Puts an output into the store of the run, as the kernel does with that of a command. */
async function stored(text: string) {
  const [handle = ""] = await evidence.keep(at.contract.project.project_id, text);
  const sha256 = handle.slice("evidence://".length);
  return { sha256, handle, bytes: Buffer.byteLength(text) };
}

/** The filters of the program (`packages/cli/src/work/filters.ts`). A test can stand between them and the kernel. */
function filtersOf(
  world: KernelWorld = at,
  way: (kernel: FilterKernel) => FilterKernel = (k) => k,
) {
  const asked: { run_id: string; sha256: string; room: number }[] = [];
  const answers: ShortOutput[] = [];
  const notes: string[] = [];
  const flags = new ContextFlags("*", [flagRow("context.output_filters", true)]);
  const kernel = way((params) => world.system.call("tokenizer.compress_tool_output", params));
  const filters = new OutputFilters({
    // watches: the real kernel answers
    kernel: async (params) => {
      asked.push(params);
      const answer = await kernel(params);
      answers.push(answer as ShortOutput);
      return answer;
    },
    runId: world.contract.run_id,
    flags,
    note: (text) => notes.push(text),
    // watches: nothing. It writes into the real record.
    record: (payload) => world.store.append({ type: "status", payload }),
  });
  return { filters, asked, answers, notes, flags };
}
/** Asks the kernel for something that it does not have, so that it refuses by itself. */
// watches: the real kernel, which is asked for something that it does not have, so that it refuses by itself.
const unknown: (kernel: FilterKernel) => FilterKernel = (kernel) => (params) =>
  kernel({ ...params, sha256: "ab".repeat(32) });

describe("a shorter output", () => {
  it("says what it is, what is missing and where all of it is", async () => {
    const { filters, asked, answers, flags } = filtersOf();
    const { sha256, handle, bytes } = await stored(MANY);
    const text = (await filters.shorten({ sha256, bytes }, 8_000)) ?? "";
    // The kernel counts the lines that say something.
    const lines = MANY.split("\n").filter((line) => line !== "").length;
    const [lead = "", ...rest] = text.split("\n");
    const found =
      /^\[pytest: (\d+) of (\d+) lines\. Left out: (.+)\. All of it: read (\S+)\]$/.exec(lead);
    expect(found?.slice(2, 3)).toEqual([String(lines)]);
    expect(found?.[4]).toBe(handle);
    // Every line is there or is counted.
    const gone = [...(found?.[3] ?? "").matchAll(/(\d+) /g)].reduce(
      (sum, [, n]) => sum + Number(n),
      0,
    );
    expect(Number(found?.[1]) + gone).toBe(lines);
    expect(rest.join("\n")).toContain("tests/test_a.py:42: AssertionError");
    expect(rest.join("\n")).toContain("test_μνήμη");
    expect(rest.join("\n")).toBe(answers[0]?.text);
    expect(asked).toEqual([{ run_id: at.contract.run_id, sha256, room: expect.any(Number) }]);
    expect(flags.uses()).toEqual({ "context.output_filters": 1 });
  });

  it("keeps the room, also with its first line", async () => {
    const mixed = `${MANY}\n${"λ".repeat(90_000)}\n${"🐑 ".repeat(9_000)}`;
    for (const output of [PYTEST, MANY, mixed, long]) {
      for (const room of [900, 2_000, 8_000]) {
        const { sha256, handle, bytes } = await stored(output);
        const text = (await filtersOf().filters.shorten({ sha256, bytes }, room)) ?? "";
        expect(text.split("\n")[0]).toContain(`${handle}]`);
        expect(Buffer.byteLength(text)).toBeLessThanOrEqual(room);
      }
    }
  });

  it("has no word around it when nothing is missing, and counts as no use of the filter", async () => {
    const { filters, answers, flags } = filtersOf();
    const whole = `${Array.from({ length: 200 }, (_, one) => `όλα ${one} καλά`).join("\n")}\n`;
    const { sha256, bytes } = await stored(whole);
    expect((await filters.shorten({ sha256, bytes }, 8_000))?.trimEnd()).toBe(whole.trimEnd());
    expect(answers[0]?.is_whole).toBe(true);
    expect(flags.uses()).toEqual({});
  });

  it("is not taken when its first line costs what it saves, and that is no failure", async () => {
    const { filters, notes, asked, answers, flags } = filtersOf();
    const few = MANY.split("\n").filter((line) => !line.includes("PASSED"));
    const passed = Array.from({ length: 3 }, (_, one) => `tests/test_b.py::test_${one} PASSED`);
    const why = Array.from(
      { length: 40 },
      (_, one) => `E       + ${one} was not there, και λείπει`,
    );
    const output = [...few.slice(0, 3), ...passed, ...few.slice(3, 11), ...why, ...few.slice(11)];
    const { sha256, bytes } = await stored(output.join("\n"));
    // Everything fits, so the model would read all of it, and nobody has to ask for the rest.
    for (let time = 0; time < 4; time += 1)
      expect(await filters.shorten({ sha256, bytes }, 8_000)).toBeNull();
    expect(asked).toHaveLength(4);
    expect(answers.map(({ is_whole, left_out }) => [is_whole, left_out.length])).toEqual(
      Array.from({ length: 4 }, () => [false, 1]),
    );
    expect(notes).toEqual([]);
    expect(flags.uses()).toEqual({});
    // Where it does not fit, something has to go anyway.
    expect(await filters.shorten({ sha256, bytes }, bytes - 1)).toContain("[pytest: ");
  });

  it("names its handle also when it fits, if a terminal hides a part of it", async () => {
    // Whoever cuts an output without a filter drops what was written over, and says nothing.
    const steps = Array.from({ length: 80 }, (_, one) => `10:00:01 INFO βήμα ${one} έγινε`);
    const output = [...steps, "10:01:01 ERROR διπλή πληρωμή\r10:01:01 INFO όλα καλά"].join("\n");
    const { sha256, handle, bytes } = await stored(output);
    const shown = await filtersOf().filters.shorten({ sha256, bytes }, 8_000);
    expect(shown).toContain(
      `Left out: 1 texts that a terminal does not show. All of it: read ${handle}]`,
    );
    expect(shown).toContain("INFO όλα καλά");
  });

  it("is not asked for where a filter could not do anything", async () => {
    const { filters, asked } = filtersOf();
    const { sha256, bytes } = await stored(MANY);
    expect(await filters.shorten({ sha256, bytes: 1_500 }, 8_000)).toBeNull();
    expect(await filters.shorten({ sha256, bytes }, 600)).toBeNull();
    expect(asked).toEqual([]);
  });
});

describe("a filter that fails", () => {
  /** What a kernel of another build could answer. stands in: that build, because this kernel gives no such answer. */
  const answers = (change: (answer: ShortOutput) => unknown) => (kernel: FilterKernel) => {
    let isFirst = true;
    // stands in: a kernel of another build, because this one gives no such answer.
    const way: FilterKernel = async (params) => {
      const answer = (await kernel(params)) as ShortOutput;
      const given = isFirst ? change(answer) : answer;
      isFirst = false;
      return given;
    };
    return way;
  };
  /** The first question is about content that the kernel does not have, so that it refuses by itself. */
  const refusesOnce = (kernel: FilterKernel): FilterKernel => {
    let isFirst = true;
    return (params) => {
      const asks = isFirst ? unknown(kernel) : kernel;
      isFirst = false;
      return asks(params);
    };
  };
  it.each([
    ["a kernel that refuses", refusesOnce],
    ["an answer that is none", answers(() => null)],
    ["an answer with a hole", answers((answer) => ({ ...answer, text: undefined }))],
    ["an empty text of something", answers((answer) => ({ ...answer, text: "  \n" }))],
    ["a longer answer", answers((answer) => ({ ...answer, text: "x".repeat(400_000) }))],
  ])("leaves the output to whoever cuts it: %s", async (_name, way) => {
    const { filters, notes, flags } = filtersOf(at, way);
    const { sha256, bytes } = await stored(MANY);
    expect(await filters.shorten({ sha256, bytes }, 8_000)).toBeNull();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("its beginning and its end are shown");
    expect(flags.uses()).toEqual({});
    // One output says nothing about the next one.
    expect(await filters.shorten({ sha256, bytes }, 8_000)).toContain("[pytest: ");
  });

  it("is said once, and a kernel that does not know the method is not asked again", async () => {
    const older = await proxyTo(at.home);
    older.forgets("tokenizer.compress_tool_output", "tokenizer.compress_tool_outptu");
    const client = await KernelClient.connect({ appHome: older.home, as: "system" });
    const { filters, notes, asked } = filtersOf(
      at,
      () => (params) => client.call("tokenizer.compress_tool_output", params),
    );
    const { sha256, bytes } = await stored(MANY);
    for (let time = 0; time < 3; time += 1)
      expect(await filters.shorten({ sha256, bytes }, 8_000)).toBeNull();
    expect(asked).toHaveLength(1);
    expect(notes).toEqual([expect.stringContaining("this kernel cannot shorten outputs")]);
    client.close();
    await older.cut();
  });

  it("three times in a row is not asked any more in this run", async () => {
    const { filters, notes, asked } = filtersOf(at, unknown);
    const { sha256, bytes } = await stored(MANY);
    for (let time = 0; time < 9; time += 1)
      expect(await filters.shorten({ sha256, bytes }, 8_000)).toBeNull();
    expect(asked).toHaveLength(3);
    expect(notes).toHaveLength(2);
  });
});

describe("a model that wants to see what a filter has left out", () => {
  /** A run of its own, whose record has what it says about its filters. */
  async function run() {
    const own = await kernelWorld({ "note.md": "x" });
    await own.begin();
    const kept = new KernelEvidence(own.system);
    const seen = filtersOf(own);
    const host = withFilterWatch(own.tools, seen.filters);
    return {
      ...{ own, ...seen },
      shorten: async (text: string) => {
        const [handle = ""] = await kept.keep(own.contract.project.project_id, text);
        const sha256 = handle.slice("evidence://".length);
        await seen.filters.shorten({ sha256, bytes: Buffer.byteLength(text) }, 8_000);
        return handle;
      },
      model: (name: string, values: object) => own.call(name, values, undefined, host),
      events: () => own.events("filter_asked"),
    };
  }

  it("again and again is evidence against the filter", async () => {
    const { shorten, answers, model, events } = await run();
    const handle = await shorten(MANY);
    const ask = { path: handle, from: 13 };
    const page = await model("read", ask);
    expect(page.ok).toBe(true);
    expect(page.text).toContain("tests/test_1.py::test_10 PASSED");
    // Once is what the handle is for.
    expect(await events()).toEqual([]);
    await model("read", ask);
    const [{ lines, shown } = { lines: 0, shown: 0 }] = answers;
    expect(await events()).toEqual([
      {
        phase: "filter_asked",
        filter: "pytest",
        asked: 2,
        outputs: 1,
        evidence: handle,
        lines,
        shown,
      },
    ]);
    // The numbers grow, the record does not grow with each page.
    for (let time = 0; time < 14; time += 1) await model("read", ask);
    expect((await events()).map(({ asked }) => asked)).toEqual([2, 4, 8, 16]);
  });

  it("counts for the filter, over all of its outputs and through any tool", async () => {
    const { shorten, own, model, events } = await run();
    const first = await shorten(MANY);
    const other = await shorten(long);
    const third = await shorten(PYTEST);
    const [whole = ""] = await new KernelEvidence(own.system).keep("demo", "never shortened");
    for (const path of [first, other, whole]) expect((await model("read", { path })).ok).toBe(true);
    expect(await events()).toEqual([]);
    const script = `const page = await tools.read({ path: ${JSON.stringify(third)} }); return page.length;`;
    expect(await model("code", { script })).toMatchObject({ ok: true });
    expect(await events()).toMatchObject([{ filter: "pytest", asked: 2, outputs: 2 }]);
  });

  it("does not count what it could not read, and a record that fails breaks no call", async () => {
    const { shorten, model, events } = await run();
    const handle = await shorten(MANY);
    // The command runs and finds nothing, so the model has not read the output that it names.
    const command = `grep -q ${handle} note.md`;
    for (let time = 0; time < 4; time += 1)
      expect(await model("bash", { command })).toMatchObject({ ok: false, code: "ERR_EXIT_CODE" });
    expect(await events()).toEqual([]);
    // The program has let go of the record of this run, so nothing can be written into it any more.
    const lost = await run();
    const kept = await lost.shorten(MANY);
    await lost.own.store.close();
    const page = () => lost.model("read", { path: kept });
    for (let time = 0; time < 2; time += 1) expect((await page()).text).toContain("PASSED");
    expect(lost.notes).toEqual([
      expect.stringContaining("a remark about a filter was not written"),
    ]);
  });
});

describe("the long output of any other tool", () => {
  const through = async (values: object, way?: (kernel: FilterKernel) => FilterKernel) => {
    const { filters, asked } = filtersOf(at, way);
    const host = withFilters({ host: at.tools, filters, evidence, maxBytes: 8_000 });
    return { outcome: await at.call("server_tool", values, undefined, host), asked };
  };

  it("is kept whole behind one handle and shown short", async () => {
    const { outcome, asked } = await through({ text: "long", fails: true });
    expect(outcome).toMatchObject({ ok: false, code: "ERR_X" });
    expect(Buffer.byteLength(outcome.text)).toBeLessThanOrEqual(8_000);
    const [handle] = outcome.text.match(/evidence:\/\/[0-9a-f]{64}/) ?? [];
    expect(await evidence.read(at.contract.project.project_id, handle ?? "")).toBe(long);
    expect(asked).toMatchObject([{ sha256: handle?.slice("evidence://".length) }]);
  });

  it("stays as it is when it fits, when it has no single handle and when the filter fails", async () => {
    const seen = async (text: string, way?: (kernel: FilterKernel) => FilterKernel) => {
      const { outcome, asked } = await through({ text }, way);
      return { text: outcome.text, asked: asked.length };
    };
    expect(await seen("short")).toEqual({ text: "short", asked: 0 });
    // The tools have a limit of their own, and what they leave has more than one handle.
    const { text } = await at.call("server_tool", { text: "huge" });
    expect(Buffer.byteLength(text)).toBeGreaterThan(PIECE_BYTES);
    expect(await seen("huge")).toEqual({ text, asked: 0 });
    expect(await seen("long", unknown)).toEqual({ text: long, asked: 1 });
  });
});
