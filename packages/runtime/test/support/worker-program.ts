/**
 * A worker as a program of its own, so that it can die as a real one does. It reads what to do from its standard input. At the write that
 * it is told, it ends itself with SIGKILL: nothing of it runs any more after that, and nobody is told. Or it holds still there, says so in
 * a file, and the test ends it.
 */
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { text } from "node:stream/consumers";
import { isDeepStrictEqual } from "node:util";
import { KernelClient } from "@harness/protocol";
import type { RunGrant } from "../../src/kernel/kernel-store.ts";
import { leadTask } from "../../src/loop/lead-task.ts";
import type { History } from "../../src/loop/ports.ts";
import type { RunSettings } from "../../src/loop/settings.ts";
import { NO_USE } from "../../src/loop/spend.ts";
import { KernelTrace } from "../../src/trace/kernel.ts";
import { adapterFor, type TestDialect } from "./replay.ts";
import { Place } from "./task.ts";
import { EXTRAS, type Extra, repairsOf } from "./worker-extras.ts";

/** Around the first write of a file, or before a look at a write of another worker. */
export type Hold = "before" | "after" | "look";

export interface WorkerOrder {
  readonly appHome: string;
  readonly grant: RunGrant;
  readonly dialect: TestDialect;
  readonly modelUrl: string;
  readonly extra: Extra;
  readonly history?: History;
  readonly settings?: Partial<RunSettings>;
  /** How often the model may repair a failed check. */
  readonly repairs?: number;
  /** A program leads the run (`leadTask`): it asks no model, and only looks whether the checks pass. */
  readonly leads?: boolean;
  /** Counted from zero: each write of the worker into the record of the kernel. */
  readonly diesAt?: { readonly write: number; readonly when: "before" | "after" };
  /** Right after the first event with these words in it is in the record. */
  readonly diesAfter?: Fits;
  readonly holdAt?: { readonly point: Hold; readonly log: string };
  /** It starts a program that lives longer than itself, as a tool may do, and logs its number. */
  readonly leavesChild?: boolean;
}

export interface Fits {
  readonly type?: string;
  readonly phase?: string;
  readonly turn?: number;
}

/** What a worker prints that came to its end. */
export interface WorkerEnd {
  readonly writes: number;
}

const order = JSON.parse(await text(process.stdin)) as WorkerOrder;
const { appHome, diesAt, holdAt, history } = order;
const system = await KernelClient.connect({ appHome, as: "system" });
const owner = await KernelClient.connect({ appHome, as: "owner" });
const at = await Place.hold({ home: appHome, system, owner }, order.grant);

let writes = 0;
/** One step of the record, and the end of this program right before it or right after it. */
async function counted<T>(act: () => Promise<T>): Promise<T> {
  const isLast = diesAt?.write === writes;
  writes += 1;
  if (isLast && diesAt?.when === "before") process.kill(process.pid, "SIGKILL");
  const result = await act();
  if (isLast) process.kill(process.pid, "SIGKILL");
  return result;
}
const { store } = at;
const { append, dispatch, settle, reconcile, reserve, settleCharge, finish } = store;
const { diesAfter } = order;
// watches: the real record of the kernel. This program ends itself at the write that the test has named.
store.append = (event) =>
  counted(async () => {
    const written = await append.call(store, event);
    const { phase, turn } = event.payload;
    const is = { type: event.type, phase, turn };
    if (diesAfter !== undefined && isDeepStrictEqual({ ...is, ...diesAfter }, is))
      process.kill(process.pid, "SIGKILL");
    return written;
  });
// watches: the same for every other write of the record.
store.dispatch = (id) => counted(() => dispatch.call(store, id));
store.settle = (id, outcome) => counted(() => settle.call(store, id, outcome));
store.reconcile = (id) => counted(() => reconcile.call(store, id));
store.reserve = (wish) => counted(() => reserve.call(store, wish));
store.settleCharge = (id, end) => counted(() => settleCharge.call(store, id, end));
store.finish = (receipt) => counted(() => finish.call(store, receipt));

const extras = EXTRAS[order.extra](at);
// The trace of this worker, under the lease epoch of its grant: a worker that takes the run over writes its own rows.
const trace = new KernelTrace({
  client: system,
  runId: order.grant.run.run_id,
  epoch: order.grant.run.lease_epoch,
  sessionId: order.grant.run.session_id,
  startedMs: Date.parse(order.grant.run.created_at),
});
async function hold(point: Hold): Promise<void> {
  if (holdAt?.point !== point) return;
  if (order.leavesChild === true) {
    const wait = ["-e", "setTimeout(() => {}, 600_000)"];
    const child = spawn(process.execPath, wait, { detached: true, stdio: "ignore" });
    appendFileSync(holdAt.log, `child ${child.pid}\n`);
  }
  appendFileSync(holdAt.log, `holds ${point}\n`);
  // Held by a timer, because a program with nothing to wait for would end.
  await new Promise((done) => setTimeout(done, 600_000));
}
if (holdAt !== undefined) {
  at.before.set("write", () => hold("before"));
  at.after.set("write", () => hold("after"));
}
const { host } = at;
if (order.leads === true) {
  const deps = { store, checks: at.checks, usage: async () => NO_USE };
  await leadTask(at.contract, deps, async ({ check }) => {
    await check();
    return { text: "", isSaid: true };
  });
} else
  await at.run(adapterFor(order.dialect, order.modelUrl), {
    ...extras,
    trace,
    ...(history === undefined ? {} : { history }),
    ...(order.settings === undefined ? {} : { settings: order.settings }),
    ...(order.repairs === undefined ? {} : { flags: repairsOf(order.repairs) }),
    // watches: the real look at an effect, where this program can stand still to be killed.
    host: {
      ...host,
      probe: async (effect, signal) => {
        await hold("look");
        return at.tools.probe(effect, signal);
      },
    },
  });
await at.close();
await trace.close();
system.close();
owner.close();
process.stdout.write(JSON.stringify({ writes } satisfies WorkerEnd));
