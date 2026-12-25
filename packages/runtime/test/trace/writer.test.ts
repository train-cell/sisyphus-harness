/**
 * The writer of the trace against the real kernel (plan §15): a burst that has no room, and a kernel that stops. Nothing of ours
 * is replaced; the kernel is a real process, and a stop is a real SIGSTOP to its own process ID.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { removeHomes, stopKernelAt } from "../../../protocol/test/client/support/real-kernel.ts";
import { KernelTrace } from "../../src/trace/kernel.ts";
import { type KernelHome, kernelHome } from "../support/kernel-run.ts";

let at: KernelHome;

beforeAll(async () => {
  at = await kernelHome();
});
afterAll(async () => {
  at.system.close();
  at.owner.close();
  await stopKernelAt(at.home);
  await at.kernel.exited;
  await removeHomes();
});

/** The spans that the kernel has stored for one trace. */
const storedIn = async (trace_id: string) =>
  (await at.system.call("ledger.query_trace", { trace_id })) as {
    name: string;
    attributes: Record<string, unknown>;
  }[];

it("a burst with no room is counted, and the last turn says how many spans were lost", async () => {
  const trace = new KernelTrace({
    client: at.system,
    runId: "run-burst",
    epoch: 1,
    sessionId: "session-burst",
    startedMs: Date.now(),
    capacity: 3,
    drainMs: 5_000,
  });
  // A burst of spans in one step: the first goes to the kernel, three wait in the queue, and the rest have no room.
  for (let number = 0; number < 20; number += 1) trace.note("harness.context.append", 1, {})({});
  expect(trace.lost).toBe(16);
  trace.turn(1, {})({});
  await trace.close();

  const stored = await storedIn("run-burst");
  expect(stored.filter((span) => span.name !== "harness.turn")).toHaveLength(4);
  const [last] = stored.filter((span) => span.name === "harness.turn");
  expect(last?.attributes.lost_spans).toBe(16);
});

it("a kernel that stops does not hold the end of the run, and the turn still says what was lost", async () => {
  const pid = at.kernel.child.pid;
  if (pid === undefined) throw new Error("the kernel of the test has no process ID");
  const trace = new KernelTrace({
    client: at.system,
    runId: "run-stopped",
    epoch: 1,
    sessionId: "session-stopped",
    startedMs: Date.now(),
    capacity: 8,
    drainMs: 300,
  });
  process.kill(pid, "SIGSTOP");
  try {
    for (let number = 0; number < 5; number += 1) trace.note("harness.context.append", 1, {})({});
    trace.turn(1, {})({});
    const began = Date.now();
    await trace.close();
    // The end waits for the queue for the setting, and then goes on: never for as long as the kernel is stopped.
    expect(Date.now() - began).toBeLessThan(5_000);
  } finally {
    process.kill(pid, "SIGCONT");
  }
  // Once the kernel runs again, the write that was sent during the stop lands and nothing else is added to it.
  await expect
    .poll(async () => (await storedIn("run-stopped")).length, { timeout: 60_000 })
    .toBe(2);
  const stored = await storedIn("run-stopped");
  const [turn] = stored.filter((span) => span.name === "harness.turn");
  expect(turn?.attributes.lost_spans).toBe(4);
  expect(trace.lost).toBe(4);
});

it("a second worker of the same run writes its own spans, and a turn it begins again is one turn in the trace", async () => {
  // The first worker writes two turns, each with one attempt. Then a second worker takes the run over, and begins the same turns again.
  const first = new KernelTrace({
    client: at.system,
    runId: "run-takeover",
    sessionId: "session-takeover",
    startedMs: Date.now(),
    epoch: 1,
  });
  first.turn(1, {})({});
  first.call(1, {})({});
  first.turn(2, {})({});
  first.call(2, {})({});
  await first.close();

  const second = new KernelTrace({
    client: at.system,
    runId: "run-takeover",
    sessionId: "session-takeover",
    startedMs: Date.now(),
    epoch: 2,
  });
  second.turn(1, {})({});
  second.call(1, {})({});
  second.turn(2, {})({});
  second.call(2, {})({});
  await second.close();

  // Nothing is counted lost: each worker writes its own rows, because its IDs carry its lease epoch. Two turns each.
  expect(first.lost).toBe(0);
  expect(second.lost).toBe(0);
  const stored = await storedIn("run-takeover");
  expect(stored.filter((span) => span.name === "harness.turn")).toHaveLength(4);
  expect(stored.filter((span) => span.name === "harness.llm.call")).toHaveLength(4);
});
