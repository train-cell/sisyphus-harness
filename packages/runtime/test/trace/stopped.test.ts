/** The trace of a run that ends between the context of a turn and its request (plan §15): nothing hangs below a span that is not there. */
import { afterAll, afterEach, expect, it } from "vitest";
import { KernelTrace } from "../../src/trace/kernel.ts";
import { metricsOf } from "../../src/trace/metrics.ts";
import { args, call, calls, closeReplays, replay, says, text } from "../support/replay.ts";
import { closePlaces, closeTasks, Place, sharedKernel } from "../support/task.ts";

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

interface Row {
  readonly span_id: string;
  readonly parent_span_id: string | null;
  readonly name: string;
  readonly start_ns: number;
  readonly status: string;
  readonly attributes: Record<string, unknown>;
}

it("a run that is stopped before its second request has that turn too, and it says that no model was asked", async () => {
  const { system } = await sharedKernel();
  const place = await Place.make();
  const { run_id, session_id, created_at, lease_epoch } = place.grant.run;
  const trace = new KernelTrace({
    client: system,
    runId: run_id,
    epoch: lease_epoch,
    sessionId: session_id,
    startedMs: Date.parse(created_at),
  });
  const { adapter, bodies } = await replay("openai", [
    calls(call("c1", "read"), args({ path: "note.md" })),
    says(text("Έγινε.")),
  ]);
  const stop = new AbortController();
  await place.run(adapter, {
    trace,
    signal: stop.signal,
    // The context of the program writes what it has counted, and only then the request goes out. The person stops in between.
    context: async ({ turn }) => {
      trace.note("harness.context.append", turn, {})({ total_tokens: 7 });
      if (turn === 2) stop.abort();
      return null;
    },
  });
  await trace.close();
  expect(bodies).toHaveLength(1);

  const rows = (await system.call("ledger.query_trace", { trace_id: run_id })) as Row[];
  const ids = new Set(rows.map(({ span_id }) => span_id));
  for (const { name, parent_span_id } of rows)
    expect(parent_span_id === null || ids.has(parent_span_id), name).toBe(true);
  const [first, second, ...others] = rows
    .filter(({ name }) => name === "harness.turn")
    .sort((a, b) => a.start_ns - b.start_ns);
  expect(others).toEqual([]);
  expect(first?.attributes).not.toHaveProperty("asked_model");
  expect(second).toMatchObject({ status: "UNSET", parent_span_id: null });
  expect(second?.attributes).toMatchObject({ turn_index: 2, asked_model: false, lost_spans: 0 });
  const [, context] = rows.filter(({ name }) => name === "harness.context.append");
  expect(context?.parent_span_id).toBe(second?.span_id);
  expect(context?.start_ns).toBeGreaterThanOrEqual(second?.start_ns ?? Number.POSITIVE_INFINITY);
  expect(metricsOf(rows).harness_turns_total).toBe(1);
});
