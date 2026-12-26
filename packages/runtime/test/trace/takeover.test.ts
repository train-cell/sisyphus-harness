/**
 * The trace of a run that a second worker takes over (plan §15). The first worker is a real program that is killed in its second
 * request; the second one, in this test, goes on from the record. The attempts of the second worker are rows of its own lease.
 */
import { afterAll, afterEach, expect, it } from "vitest";
import { KernelTrace } from "../../src/trace/kernel.ts";
import { dieAfter, killWorkers } from "../support/deaths.ts";
import { args, call, calls, closeReplays, replay, says, text } from "../support/replay.ts";

afterEach(closeReplays);
afterAll(killWorkers);

interface Row {
  readonly span_id: string;
  readonly parent_span_id: string | null;
  readonly name: string;
  readonly attributes: Record<string, unknown>;
}

it("a worker that takes a run over goes on in the same trace, and loses no attempt of its own", async () => {
  const work = {
    turns: () => [calls(call("c1", "read"), args({ path: "a.txt" })), says(text("Έγινε."))],
  };
  // The first worker is killed when it asks for its second request. Its first attempt was answered and written.
  const death = await dieAfter(work, { phase: "request", turn: 2 });
  const { run_id, session_id, created_at } = death.grant.run;
  const epochOfFirst = death.grant.run.lease_epoch;
  const epochOfSecond = (await death.system.call("run.get", { run_id })).lease_epoch;
  expect(epochOfSecond).toBeGreaterThan(epochOfFirst);

  const { adapter, server } = await replay("openai", [says(text("Έγινε."))]);
  const second = new KernelTrace({
    client: death.system,
    runId: run_id,
    epoch: epochOfSecond,
    sessionId: session_id,
    startedMs: Date.parse(created_at),
  });
  await death.at.run(adapter, { trace: second });
  await second.close();
  expect(second.lost).toBe(0);

  const stored = (await death.system.call("ledger.query_trace", { trace_id: run_id })) as Row[];
  // A model attempt belongs to the worker of its turn, so the lease of the turn tells whose attempt it is.
  const leaseOf = new Map(
    stored
      .filter((row) => row.name === "harness.turn")
      .map((row) => [row.span_id, row.attributes.lease_epoch]),
  );
  const attemptsOf = (lease: number) =>
    stored.filter(
      (row) => row.name === "harness.llm.call" && leaseOf.get(row.parent_span_id ?? "") === lease,
    );
  // Every request that reached the second worker's model has its own row, under its own lease.
  expect(attemptsOf(epochOfSecond)).toHaveLength(server.player.requests.length);
  // The first worker's rows are not asserted: spans it had queued but not sent when it was killed are never written, and
  // a killed process cannot count them. The collision of IDs between two leases is shown in writer.test.ts.
}, 60_000);
