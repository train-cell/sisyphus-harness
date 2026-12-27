/**
 * A kill of the parts of the lasting program that `job-kills.test.ts` and `lasting-orphan.test.ts` do not kill: its channel, a step of its night, and
 * everything that is at work at the same moment, as in a power cut (plan §13, R26). Whatever dies, nothing happens twice, nothing is lost, and nobody
 * works on. A kill is a real SIGKILL of a real process that this test has started, by its own pid.
 * stands in: the servers of WhatsApp, by the played transport and the fake channel, and the replay server for a real model.
 */
import { CronService, parseBlueprint, SystemClock } from "@harness/cron";
import type { ContractTypes, KernelClient } from "@harness/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";
import { killKernel, startKernel } from "../../protocol/test/client/support/real-kernel.ts";
import { says, text } from "../../runtime/test/support/replay.ts";
import { nightPass } from "../src/daemon/night.ts";
import { readState } from "../src/daemon/state.ts";
import { OBSERVE, storedFlags } from "../src/work/flags.ts";
import { ALERTS } from "../src/work/job-wish.ts";
import { DaemonPhone } from "./support/daemon-phone.ts";
import { type DaemonProcess, isGone, programsOf, workersOf } from "./support/daemon-process.ts";

const HOUR = 3_600_000;
const WITHIN = { timeout: 60_000 };
let phone: DaemonPhone;
let daemon: DaemonProcess;
let letGo: () => void;

beforeEach(async () => {
  letGo = () => undefined;
  phone = await DaemonPhone.open();
}, 120_000);
afterEach(async () => {
  letGo();
  await phone.ends(daemon);
});

const start = () => phone.start();
const state = () => readState(phone.shop.at.home);
/** The program of the channel, when it is on: not the one of the state before. */
async function channelOf(before = 0): Promise<number> {
  const now = () => {
    const { running, pid } = state()?.channels?.whatsapp ?? {};
    return running === true && pid !== before && state()?.pid === daemon.child.pid ? pid : null;
  };
  await expect.poll(now, WITHIN).not.toBeNull();
  return now() ?? 0;
}
const came = (words: string) => phone.came(words);
const rowsOf = async (job_id: string): Promise<ContractTypes["CronExecution"][]> =>
  phone.shop.at.system.call("cron.history", { job_id, limit: 10 });

/** A reminder of the owner that goes to the phone. */
async function reminder(said: string): Promise<{ job_id: string; service: CronService }> {
  const { owner } = phone.shop.at;
  const service = new CronService({ call: owner.call.bind(owner), clock: new SystemClock() });
  const { job_id } = await service.save(
    service.propose({
      ...{ name: said, text: "κάθε μέρα στις 5", timezone: "UTC", delivery_channel: ALERTS },
      does: parseBlueprint({ format: "cron_blueprint/1", kind: "remind", text: said }),
    }),
  );
  return { job_id, service };
}

/** The night learns from the runs that have ended, so it has a step that starts the engine. */
const observes = (owner: KernelClient) =>
  owner.call("flags.set", {
    flag_id: OBSERVE,
    model_id: "*",
    value: { kind: "switch", value: true },
    default_value: { kind: "switch", value: false },
    proven_benefit: false,
  });
/** The program of the step that works now. It is there for a second or so, so it is looked for without a pause. */
async function stepAtWork(): Promise<number> {
  for (const until = Date.now() + WITHIN.timeout; Date.now() < until; ) {
    const [pid] = programsOf(daemon, "harness_evolve");
    if (pid !== undefined) return pid;
    await new Promise((done) => setImmediate(done));
  }
  throw new Error(`no step of the night began: ${daemon.log()}`);
}
const nightRow = async (name: string): Promise<Record<string, unknown>> => {
  const rows = await storedFlags(phone.shop.at.system);
  const value = rows.find(({ flag_id }) => flag_id === name)?.value;
  return value?.kind === "text" ? JSON.parse(value.value) : {};
};
const stepRow = () => nightRow("daemon.night.observe");

it("the channel: another one starts, and what was sent meanwhile comes once", async () => {
  daemon = await start();
  const { job_id, service } = await reminder("Πάρε τα χάπια");
  const killed = await channelOf();
  process.kill(killed, "SIGKILL");
  await service.runNow(job_id);
  await channelOf(killed);
  await isGone(killed);
  await expect.poll(() => came("Πάρε τα χάπια").length, WITHIN).toBe(1);

  // A second one shows that the channel has gone through what waited: nothing of the first comes again.
  await service.runNow(job_id);
  await expect.poll(() => came("Πάρε τα χάπια").length, WITHIN).toBe(2);
  expect((await rowsOf(job_id)).map(({ status }) => status)).toEqual(["succeeded", "succeeded"]);

  // The last thing that a killed program has written is that its channel runs. The status knows better.
  await phone.ends(daemon);
  expect(state()?.channels?.whatsapp?.running).toBe(true);
  const said = await phone.shop.cli(["daemon", "status", "--json"]);
  expect(said.json()).toMatchObject({
    running: false,
    channels: [{ on: true, running: false, pid: null }],
  });
}, 180_000);

it("a step of the night: it is a try, the program goes on, and the next try does it once", async () => {
  await observes(phone.shop.at.owner);
  daemon = await start();
  // The program itself is killed first: its step ends with it, and the next program begins the step again.
  // The kernel stands still meanwhile, so the step does not end because it is done: it would wait for its answer.
  const orphan = await stepAtWork();
  // A step gives up on a silent kernel after a few seconds too. That it ends with its program is what this word does (`test_long_command.py`).
  expect(programsOf(daemon, "--stop-when-stdin-closes")).toContain(orphan);
  phone.shop.at.kernel.child.kill("SIGSTOP");
  await daemon.kill();
  await isGone(orphan);
  phone.shop.at.kernel.child.kill("SIGCONT");
  expect(await stepRow()).toEqual({});

  daemon = await start();
  process.kill(await stepAtWork(), "SIGKILL");
  await expect.poll(async () => (await stepRow()).s, WITHIN).toBe("wait");
  expect(await stepRow()).toMatchObject({ k: 1 });
  const looked = state()?.last_look_at;
  await expect.poll(() => state()?.last_look_at, WITHIN).not.toBe(looked);
  expect(programsOf(daemon, "harness_evolve")).toEqual([]);

  // The pause before the next try is over a while later.
  const later = new Date(Date.now() + HOUR / 2);
  const signal = new AbortController().signal;
  expect(await nightPass(phone.shop.at.home, { signal, now: () => later })).toBe("done");
  expect(await stepRow()).toMatchObject({ s: "done", k: 1 });
  expect(await nightPass(phone.shop.at.home, { signal, now: () => later })).toBe("already_done");
}, 180_000);

it("the program, the kernel, the channel and the worker of a job at once: the job ends once and is told once, and it runs the next time", async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  letGo = resolve;
  const { shop } = phone;
  await shop.scene([says(text("Αυτό δεν θα φτάσει ποτέ."))], { sleep: () => promise });
  daemon = await start();
  const channel = await channelOf();
  const words = ["cron", "task", "every day at 5", "Πες κάτι", "--name", "Νέα", "--yes", "--json"];
  const made = await shop.cli([...words, "--channel", ALERTS]);
  const { job_id } = made.json() as { job_id: string };
  expect(await shop.cli(["cron", "run", job_id])).toMatchObject({ exit: 0 });
  await expect
    .poll(async () => {
      const { runs } = await shop.at.system.call("run.list", { origin_id: "cron_run", limit: 10 });
      return runs.map((run) => run.state);
    }, WITHIN)
    .toEqual(["running"]);
  const [worker = 0] = workersOf(daemon);
  expect(worker).toBeGreaterThan(0);

  await cut([worker, channel]);
  await expect.poll(async () => (await rowsOf(job_id))[0]?.status, WITHIN).toBe("failed");
  expect(await rowsOf(job_id)).toHaveLength(1);
  await expect.poll(() => came("Νέα").length, WITHIN).toBe(1);

  letGo();
  await shop.modelSays([says(text("Τώρα έγινε."))]);
  expect(await shop.cli(["cron", "run", job_id])).toMatchObject({ exit: 0 });
  await expect.poll(() => came("Τώρα έγινε.").length, WITHIN).toBe(1);
  expect((await rowsOf(job_id)).map(({ status }) => status)).toEqual(["succeeded", "failed"]);
  expect(came("το πρόγραμμά της σταμάτησε")).toHaveLength(1);
}, 180_000);

it("the program, the kernel, the channel and a step of the night at once: the night goes on with that step and ends once", async () => {
  await observes(phone.shop.at.owner);
  daemon = await start();
  const channel = await channelOf();
  await cut([await stepAtWork(), channel]);
  await expect.poll(async () => (await nightRow("daemon.night")).e, WITHIN).toBeDefined();
  // The kill of the step was no try: the program that counts them was killed with it.
  expect(await stepRow()).toMatchObject({ s: "done", k: 0 });
  await channelOf(channel);
}, 180_000);

/** Everything ends at once, and the computer comes back: another kernel and another lasting program. */
async function cut(programs: readonly number[]): Promise<void> {
  const { at } = phone.shop;
  for (const pid of programs) process.kill(pid, "SIGKILL");
  daemon.child.kill("SIGKILL");
  await killKernel(at.kernel);
  await daemon.kill();
  for (const pid of programs) await isGone(pid);
  await startKernel(at.home);
  daemon = await start();
}
