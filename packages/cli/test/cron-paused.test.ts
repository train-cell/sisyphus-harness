/**
 * A job that does nothing any more, over the real kernel (plan H9, §13, docs/guides/CRON.md): who paused it, what a person types so that it goes
 * on, and a one-time job whose moment has passed. `cron`, `daemon status` and the page of the jobs say the same. No lasting program runs here, so
 * nothing starts a job by itself.
 */
import type { SiteDaemon } from "@harness/bff";
import type { JobLine } from "@harness/cron";
import { SystemClock } from "@harness/cron";
import type { KernelClient } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  kernelBinary,
  killKernel,
  removeHomes,
} from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import { lastingOf } from "../src/daemon/view.ts";
import { jobsViewOf } from "../src/work/jobs.ts";
import { cli } from "./support/terminal.ts";

const GREEK = { LANG: "el_GR.UTF-8" };
let at: KernelHome;
const run = (words: string[], env: Record<string, string> = {}) =>
  cli(words, { env: { APP_HOME: at.home, HARNESS_KERNEL_BIN: kernelBinary(), ...env } });

beforeAll(async () => {
  at = await kernelHome();
});
afterAll(async () => {
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  await removeHomes();
});

async function add(name: string, when: string): Promise<string> {
  const words = ["cron", "add", when, "--does", "Πάρε τα χάπια", "--name", name, "--yes"];
  const said = await run([...words, "--tz", "Europe/Athens", "--json"]);
  expect(said, said.err).toMatchObject({ exit: 0 });
  return (said.json() as { job_id: string }).job_id;
}

/** What `cron` says of one job, without the ends of its lines. */
async function linesOf(name: string, env: Record<string, string> = {}): Promise<string> {
  const { out } = await run(["cron"], env);
  const [, after = ""] = out.split(`  ${name}\n`);
  return (after.split(/\njob-/u)[0] ?? "").replace(/\s+/gu, " ").trim();
}
const stateOf = async (name: string): Promise<JobLine | undefined> =>
  ((await run(["cron", "--json"])).json() as JobLine[]).find((line) => line.name === name);

const pageOf = async (name: string, language: "en" | "el") => {
  const call = at.owner.call.bind(at.owner);
  const { items } = await jobsViewOf(call, { language }, new SystemClock());
  return items.find((job) => job.name === name);
};

/** As the scheduler writes it: a run that somebody asked for, and its end. */
async function runOnce(system: KernelClient, job_id: string, status: "failed" | "succeeded") {
  const { asked_utc = null } = await system.call("cron.trigger_now", { job_id });
  const scheduled_utc = new Date().toISOString();
  const about = { job_id, scheduled_utc, at_utc: scheduled_utc, summary: {} };
  const { lease_epoch } = await system.call("cron.record_execution", {
    ...{ ...about, status: "running" as const },
    ...(asked_utc === null ? {} : { answers_utc: asked_utc }),
  });
  await system.call("cron.record_execution", { ...about, status, lease_epoch });
}

describe("a job that a person has paused at the terminal", () => {
  it("says that they did it, and what to type so that it goes on, in both languages and on the page", async () => {
    const id = await add("χάπια", "κάθε μέρα στις 9");
    expect(await run(["cron", "pause", id])).toMatchObject({ exit: 0 });
    expect(await linesOf("χάπια")).toMatch(
      new RegExp(`You paused it, \\d{4}-.*\\. It goes on with: cron resume ${id}$`, "u"),
    );
    expect(await linesOf("χάπια", GREEK)).toMatch(
      new RegExp(`Την έβαλες εσύ σε παύση, \\d{4}-.*\\. Συνεχίζει με: cron resume ${id}$`, "u"),
    );
    expect((await pageOf("χάπια", "en"))?.paused).toMatch(/^You paused it, \d{4}-.*\.$/u);
    expect((await pageOf("χάπια", "el"))?.paused).toMatch(/^Την έβαλες εσύ σε παύση, \d{4}-.*\.$/u);

    // They know of it, so it is nothing that waits for them.
    const { waiting } = (await run(["daemon", "status", "--json"])).json() as SiteDaemon;
    expect(waiting).toMatchObject({ count: 0, jobs: [] });

    expect(await run(["cron", "resume", id])).toMatchObject({ exit: 0 });
    expect((await pageOf("χάπια", "en"))?.paused).toBeNull();
    expect(await linesOf("χάπια")).not.toContain("cron resume");
  });
});

describe("a job that five failures in a row have paused", () => {
  it("waits for the person by name, with the way to its runs and the way on", async () => {
    const id = await add("nightly look", "every day at 3");
    for (let time = 0; time < 5; time += 1) await runOnce(at.system, id, "failed");

    const said = await linesOf("nightly look");
    expect(said).toContain("It was paused by itself, after five failures in a row, ");
    expect(said).toContain(`Why: cron history ${id}. When that is repaired: cron resume ${id}`);
    expect((await pageOf("nightly look", "en"))?.paused).toContain("after five failures in a row");
    expect((await pageOf("nightly look", "el"))?.paused).toContain("πέντε αποτυχίες στη σειρά");

    const { waiting } = (await run(["daemon", "status", "--json"])).json() as SiteDaemon;
    expect(waiting).toMatchObject({ count: 1, jobs: [{ job_id: id, name: "nightly look" }] });
    const english = (await run(["daemon", "status"])).out;
    expect(english).toContain("waits for you: 1");
    expect(english).toContain("nightly look: paused after five failures in a row.");
    expect(english).toContain(`cron history ${id}`);
    const greek = (await run(["daemon", "status"], GREEK)).out;
    expect(greek).toContain("nightly look: σε παύση μετά από πέντε αποτυχίες στη σειρά.");
    expect(greek).toContain(`cron resume ${id}`);

    expect(await run(["cron", "resume", id])).toMatchObject({ exit: 0 });
    expect((await run(["daemon", "status"])).out).toContain("waits for you: nothing");
  });
});

describe("a one-time job whose moment has passed", () => {
  /** Its moment comes, and the scheduler begins the run of it: no moment comes after it. */
  const begin = async (job_id: string) => {
    const { items } = await at.system.call("cron.list", {});
    const scheduled_utc = items.find((job) => job.job_id === job_id)?.next_run_utc ?? "";
    const about = { job_id, scheduled_utc, at_utc: scheduled_utc, summary: {} };
    const { lease_epoch } = await at.system.call("cron.record_execution", {
      ...{ ...about, status: "running", next_run_utc: null },
    });
    return () =>
      at.system.call("cron.record_execution", { ...about, status: "succeeded", lease_epoch });
  };

  it("is active until its run has ended, and then over, at the terminal and on the page", async () => {
    const id = await add("one reminder", "in 20 minutes");
    expect(await stateOf("one reminder")).toMatchObject({ state: "active", is_over: false });
    const end = await begin(id);
    expect(await stateOf("one reminder")).toMatchObject({ state: "active", is_over: false });
    expect(await pageOf("one reminder", "en")).toMatchObject({ enabled: true, over: null });
    await end();
    expect(await stateOf("one reminder")).toMatchObject({ state: "over", is_over: true });
    const said = await linesOf("one reminder");
    expect(said).toContain("Its one moment has passed. Nothing starts it by itself any more.");
    expect((await pageOf("one reminder", "el"))?.over).toBe(
      "Η μία της στιγμή πέρασε. Τίποτα δεν την ξεκινά πια από μόνο του.",
    );

    // The first screen counts it with the jobs that begin nothing by themselves.
    const { on, jobs } = await lastingOf({ ...at, appHome: at.home });
    expect({ on, jobs }).toEqual({ on: 2, jobs: 3 });

    // Somebody asks for it once more: until that run has ended it is at work again.
    expect(await run(["cron", "run", id])).toMatchObject({ exit: 0 });
    expect(await stateOf("one reminder")).toMatchObject({ state: "active", is_over: false });
  });

  it("is told no way to go on when it was paused before its moment came, because a resume would be refused", async () => {
    const id = "job-too-late";
    await at.owner.call("cron.register", {
      ...{ job_id: id, name: "too late", timezone: "Europe/Athens", origin_kind: "human" },
      trigger: { kind: "once", at_utc: new Date(Date.now() - 60_000).toISOString() },
      ...{ blueprint_sha256: "ab".repeat(32), missed_run_policy: "skip", permissions: [] },
      next_run_utc: null,
    });
    await at.owner.call("cron.pause", { job_id: id });
    const said = await linesOf("too late");
    expect(said).toContain("You paused it, ");
    expect(said).toMatch(/Its one moment has passed\. Nothing starts it by itself any more\.$/u);
    expect((await run(["cron", "resume", id])).err).toContain("the time of this timer has passed");
  });
});
