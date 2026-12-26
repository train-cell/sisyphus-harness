/**
 * The trace of a run as the waterfall reads it (plan §15): the spans of a run come from the kernel as they were written, and a session
 * sees the spans of its own projects only. A thousand spans come in one answer, and the time it takes is printed as measured.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writesLargeTrace } from "../../cli/test/support/large-trace.ts";
import { Lab } from "./support/lab.ts";
import { Browser, codeOf } from "./support/web.ts";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

interface Span {
  readonly span_id: string;
  readonly parent_span_id: string | null;
}

async function writeSpan(trace_id: string, span_id: string, parent: string | null, at: number) {
  await lab.at.system.call("ledger.write_span", {
    trace_id,
    span_id,
    parent_span_id: parent,
    name: "harness.tool.exec",
    start_ns: at * 1000,
    end_ns: at * 1000 + 500,
    status: "OK",
    attributes: {},
    events: [],
  });
}

describe("the trace of a run", () => {
  it("is given to a session of its project, and refused to a session of another", async () => {
    await lab.run("run-trace-owned", "demo");
    for (const at of [1, 2, 3])
      await writeSpan(
        "run-trace-owned",
        `span-owned-${at}`,
        at === 1 ? null : `span-owned-${at - 1}`,
        at,
      );
    const server = await lab.serve();
    const mine = await Browser.signIn(server, { projects: new Set(["demo"]) });
    const seen = await mine.read<{ items: Span[] }>("/traces/run-trace-owned");
    expect(seen.items.map((one) => one.span_id).sort()).toEqual([
      "span-owned-1",
      "span-owned-2",
      "span-owned-3",
    ]);
    const theirs = await Browser.signIn(server, { projects: new Set(["elsewhere"]) });
    const refused = await theirs.get("/traces/run-trace-owned");
    expect([refused.status, codeOf(refused)]).toEqual([404, "ERR_NOT_FOUND"]);
    const whole = await Browser.signIn(server);
    const all = await whole.read<{ items: Span[] }>("/traces/run-trace-owned");
    expect(all.items).toHaveLength(3);
  });

  it("is given whole when it is more than one answer of the kernel holds", async () => {
    await lab.run("run-trace-large", "demo");
    await writesLargeTrace(lab.at.system, "run-trace-large");
    const browser = await Browser.signIn(await lab.serve(), { projects: new Set(["demo"]) });
    const got = await browser.read<{ items: Span[] }>("/traces/run-trace-large");
    expect(got.items).toHaveLength(2);
  });

  it("gives a thousand spans in one answer, and says how long it took", async () => {
    for (let at = 0; at < 1000; at++)
      await writeSpan("trace-thousand-1", `span-big-${at}`, at === 0 ? null : "span-big-0", at);
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const started = performance.now();
    const got = await browser.read<{ items: Span[] }>("/traces/trace-thousand-1");
    const took = performance.now() - started;
    expect(got.items).toHaveLength(1000);
    // Printed as it is measured: the number goes into the trace document.
    process.stdout.write(`GET /traces of 1000 spans took ${took.toFixed(1)} ms\n`);
  });
});
