/** The next model waits for the place of the run before it, whose last command can still be there (plan §8.2, decision D32). */
import { KernelClient } from "@harness/protocol";
import { afterAll, beforeAll, expect, it } from "vitest";
import { proxyTo } from "../../runtime/test/support/kernel-proxy.ts";
import { closeReplays } from "../../runtime/test/support/replay.ts";
import { readModels } from "../src/models/settings.ts";
import { begin, type Job } from "../src/work/begin.ts";
import { checksFor } from "../src/work/checks.ts";
import { WORKER } from "../src/work/detach.ts";
import { projectAt } from "../src/work/project.ts";
import { chooseForRun } from "../src/work/route.ts";
import { takeoverAfter } from "../src/work/takeover.ts";
import { ends, linesIn, receiptOf, writesOn } from "./support/taken.ts";
import { many, down as overloaded, twoModels, UNASKED } from "./support/two-models.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await twoModels(shop, [], []);
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const never = new AbortController().signal;

/** A run that a model works on, and a second model beside it. */
async function begun(runId: string, system = shop.at.system): Promise<Job> {
  const { home } = shop.at;
  const caps = { max_turns: 5 };
  const chosen = await chooseForRun({
    ...{ system, appHome: home, file: await readModels(home), root: shop.root },
    ...{ goal: "Γράψε κάτι", changes: true, places: [], caps, preference: "balanced" },
    ...{ localOnly: false, wordBytes: 0, note: () => undefined, signal: never },
  });
  const grant = await begin(system, {
    ...{ chosen, project: await projectAt(shop.root, shop.env), runId },
    ...{ goal: "Γράψε κάτι", mode: "accept_edits", scope: ["."], caps, hasServers: false },
    checks: checksFor("accept_edits", [], null),
  });
  const tried = [chosen.choice.selected.route.routeId];
  const { model, privacy: _, ...routed } = chosen;
  return {
    ...{ grant, model: model.name, after: null, hasServers: false, patienceMs: 0 },
    route: { routed, tried },
  };
}

const down = (job: Job) => ends(shop.at, job.grant, "failed", "provider_overloaded");

/** A run below this one, in the same place. */
function below({ run }: Job["grant"], run_id: string): Promise<Job["grant"]> {
  const contract = { ...run.contract, run_id };
  return shop.at.system.call("run.submit", { contract, parent_run_id: run.run_id });
}

/**
 * An agent of a task whose provider was down. Another agent of the same task has begun in its place and lives on, longer than anybody
 * waits.
 */
async function inTheWay(name: string) {
  const lead = await begun(name);
  const job = { ...lead, grant: await below(lead.grant, `${name}-agent`) };
  const receipt = await down(job);
  await below(lead.grant, `${name}-other`);
  return { job, receipt };
}

const followersOf = async (run_id: string) => {
  const { runs } = await shop.at.system.call("run.list", { limit: 500 });
  return runs.filter(({ parent_run_id }) => parent_run_id === run_id);
};

it("waits until the last command of the run before it has ended", async () => {
  const job = await begun("run-first");
  await writesOn(shop.at, shop.root, "run-first");
  const ending = down(job);
  const receipt = await receiptOf(shop.at, "run-first");
  await expect(below(job.grant, "run-too-early")).rejects.toMatchObject({
    code: "ERR_WRITE_TAKEN",
  });
  const next = await takeoverAfter(shop.at.system, job, receipt, never);
  const written = linesIn(shop.root);
  expect(next).toMatchObject({ job: { model: "large/replay-model" } });
  await new Promise((done) => setTimeout(done, 500));
  expect(linesIn(shop.root)).toBe(written);
  await ending;
});

it("asks the other model that the person allows when a limit of money is reached at the provider", async () => {
  const job = await begun("run-spent");
  const receipt = await ends(shop.at, job.grant, "failed", "provider_quota");
  const next = await takeoverAfter(shop.at.system, job, receipt, never);
  expect(next).toMatchObject({
    notice: expect.stringContaining("takes no more requests at the moment"),
    job: { model: "large/replay-model" },
  });
});

it("does not begin when that command does not end, and says why", async () => {
  const { job, receipt } = await inTheWay("run-second");
  const next = await takeoverAfter(shop.at.system, job, receipt, never);
  expect(next).toEqual({ why: expect.stringContaining("still at work in the same place") });
  expect(await followersOf("run-second-agent")).toEqual([]);
});

it("does not wait any more when a person has stopped the task", async () => {
  const { job, receipt } = await inTheWay("run-third");
  const begins = Date.now();
  const next = await takeoverAfter(shop.at.system, job, receipt, AbortSignal.timeout(1_000));
  expect(next).toBeNull();
  // Without the stop it waits for twenty seconds.
  expect(Date.now() - begins).toBeLessThan(15_000);
  expect(await followersOf("run-third-agent")).toEqual([]);
});

it("hides no other error", async () => {
  const job = await begun("run-fourth");
  const receipt = await down(job);
  // An earlier build of the kernel does not know what is asked.
  const proxy = await proxyTo(shop.at.home);
  proxy.forgets("run.submit", "run.sumbit");
  const system = await KernelClient.connect({ appHome: proxy.home, as: "system" });
  try {
    await expect(takeoverAfter(system, job, receipt, never)).rejects.toMatchObject({
      code: "ERR_UNKNOWN_METHOD",
    });
  } finally {
    system.close();
    await proxy.cut();
  }
});

it("leaves no run behind that the kernel began while the person stopped the task", async () => {
  const job = await begun("run-fifth");
  const receipt = await down(job);
  const proxy = await proxyTo(shop.at.home);
  proxy.delays("run.submit", 1_500);
  const system = await KernelClient.connect({ appHome: proxy.home, as: "system" });
  try {
    expect(await takeoverAfter(system, job, receipt, AbortSignal.timeout(500))).toBeNull();
    expect(proxy.asked).toContain("run.submit");
    expect(await followersOf("run-fifth")).toMatchObject([
      { state: "cancelled", state_reason: "system_cancelled" },
    ]);
  } finally {
    system.close();
    await proxy.cut();
  }
});

it("leaves no run behind whose decision the kernel does not take", async () => {
  const proxy = await proxyTo(shop.at.home);
  proxy.forgets("route.record", "route.recrod");
  const system = await KernelClient.connect({ appHome: proxy.home, as: "system" });
  try {
    await expect(begun("run-sixth", system)).rejects.toMatchObject({ code: "ERR_UNKNOWN_METHOD" });
    const { state } = await shop.at.system.call("run.get", { run_id: "run-sixth" });
    expect(state).toBe("cancelled");
  } finally {
    system.close();
    await proxy.cut();
  }
});

it("a program in the background ends the run of the next model too when that one cannot begin", async () => {
  await twoModels(shop, many(overloaded(), 8), UNASKED);
  const job = await begun("run-seventh");
  const working = shop.cli([WORKER, "--plain"], { input: JSON.stringify(job) });
  const next = () => followersOf("run-seventh");
  await expect.poll(async () => (await next()).length, { timeout: 60_000 }).toBe(1);
  // The next model waits for two seconds, and in these the person takes it out of the file.
  shop.models({ default: "other/model", providers: [] });
  const { exit, err } = await working;
  expect(exit).not.toBe(0);
  expect(err).toContain("It never began, so it has ended as failed");
  expect(await next()).toMatchObject([{ state: "failed", state_reason: "crashed" }]);
}, 90_000);
