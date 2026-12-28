/** A run is there before the program that works on it. When that program fails before its first step, the run ends, and nobody waits for it. */
import { KernelClient } from "@harness/protocol";
import { KernelRunStore } from "@harness/runtime";
import { afterAll, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { KernelDoor } from "../src/kernel.ts";
import { readModels } from "../src/models/settings.ts";
import { shortId } from "../src/runs.ts";
import { begin, type Job } from "../src/work/begin.ts";
import { checksFor } from "../src/work/checks.ts";
import { WORKER } from "../src/work/detach.ts";
import { projectAt } from "../src/work/project.ts";
import { chooseForRun } from "../src/work/route.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
/** The places that this file itself holds between its tests. */
let own = 0;
const places = () => shop.at.system.call("kernel.resource_status", {});
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έγινε."))]);
  own = (await places()).clients;
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

/** What `run --detach` hands to the program in the background. */
async function given(runId: string): Promise<Job> {
  const { system, home } = shop.at;
  const caps = { max_turns: 5 };
  const chosen = await chooseForRun({
    ...{ system, appHome: home, file: await readModels(home), root: shop.root },
    ...{ goal: "Πες κάτι", changes: false, places: [], caps, preference: "balanced" },
    ...{ localOnly: false, wordBytes: 0, note: () => undefined },
    signal: new AbortController().signal,
  });
  const grant = await begin(system, {
    ...{ chosen, project: await projectAt(shop.root, shop.env), runId },
    ...{ goal: "Πες κάτι", mode: "plan", scope: ["."], caps, hasServers: false },
    checks: checksFor("plan", [], null),
  });
  return { grant, model: chosen.model.name, after: null, hasServers: false, patienceMs: 0 };
}

/** Takes every place that the kernel has left. */
async function fill(): Promise<KernelClient[]> {
  const held: KernelClient[] = [];
  // A busy computer hears late that the clients of the test before have gone. Counted as there, they would leave their places free afterwards.
  const taken = async () => (await places()).clients;
  await expect.poll(taken, { timeout: 30_000 }).toBeLessThanOrEqual(own);
  const { max_clients, clients } = await places();
  for (let free = max_clients - clients; free > 0; free -= 1)
    held.push(await KernelClient.connect({ appHome: shop.at.home, as: "system" }));
  return held;
}

const works = (job: Job) => shop.cli([WORKER, "--plain"], { input: JSON.stringify(job) });
const stateOf = async (run_id: string) => (await shop.at.system.call("run.get", { run_id })).state;

it("a run whose program finds its model gone ends as failed, and the first reason is still told", async () => {
  const job = await given("run-model-gone");
  const { exit, err } = await works({ ...job, model: "replay/no-such-model" });
  expect(exit).not.toBe(0);
  expect(err).toContain("no-such-model");
  expect(err).toContain(shortId({ run_id: "run-model-gone" }));
  expect(err).toContain("It never began, so it has ended as failed");
  expect(await stateOf("run-model-gone")).toBe("failed");
}, 60_000);

it("a run whose program finds no place at a full kernel ends as failed once there is room", async () => {
  const job = await given("run-no-place");
  const held = await fill();
  const working = works(job);
  // Its time for connecting is five seconds, and the program has given up when there is room again.
  await new Promise((done) => setTimeout(done, 7_000));
  expect(await stateOf("run-no-place")).toBe("accepted");
  for (const client of held) client.close();
  const { exit, err } = await working;
  expect(exit).not.toBe(0);
  expect(err).toContain("ERR_TOO_MANY_CLIENTS");
  expect(await stateOf("run-no-place")).toBe("failed");
}, 90_000);

it("a run that has begun is left as it is, so that somebody can go on with it", async () => {
  const job = await given("run-has-begun");
  const store = await KernelRunStore.connect({ appHome: shop.at.home, grant: job.grant });
  await store.append({ type: "status", payload: {}, nextState: "running" });
  // Its worker is gone, so the kernel would close the run for whoever asks.
  await store.close();
  const { exit, err } = await works({ ...job, model: "replay/no-such-model" });
  expect(exit).not.toBe(0);
  expect(err).not.toContain("It never began");
  expect(await stateOf("run-has-begun")).toBe("running");
}, 60_000);

it("a run that somebody else has taken over meanwhile is theirs, also when they have not begun yet", async () => {
  const job = await given("run-taken-over");
  const held = await fill();
  const working = works(job);
  // The kernel gives the run away five seconds after its token was given, and nobody has used that.
  await new Promise((done) => setTimeout(done, 7_000));
  const { run } = await shop.at.system.call("run.take_over", { run_id: "run-taken-over" });
  expect(run).toMatchObject({ state: "accepted", lease_epoch: job.grant.run.lease_epoch + 1 });
  for (const client of held) client.close();
  const { exit, err } = await working;
  expect(exit).not.toBe(0);
  expect(err).not.toContain("It never began");
  expect(await stateOf("run-taken-over")).toBe("accepted");
}, 90_000);

it("a program that has found no place at a full kernel finds one the next time that it asks", async () => {
  const held = await fill();
  const door = new KernelDoor(shop.env);
  await expect(door.system()).rejects.toMatchObject({ code: "ERR_TOO_MANY_CLIENTS" });
  for (const client of held) client.close();
  expect(await (await door.system()).call("kernel.ping", {})).toMatchObject({ pong: true });
  await door.close();
}, 60_000);

it("whoever watches a run whose program was killed before its first step hears what can be done", async () => {
  await given("run-killed");
  const over = AbortSignal.timeout(14_000);
  const { err } = await shop.cli(["watch", "run-killed"], { interrupted: over, columns: 1_000 });
  expect(err).toContain("nobody has begun this run yet");
  expect(err).toContain(`resume ${shortId({ run_id: "run-killed" })}`);
  expect(await stateOf("run-killed")).toBe("accepted");
}, 60_000);

it("a program that finds one place and not the next gives that one back, and ends its run with it", async () => {
  const job = await given("run-one-place");
  const held = await fill();
  held.pop()?.close();
  // Nobody else lets go of a place.
  const { err } = await works(job);
  expect(err).toContain("ERR_TOO_MANY_CLIENTS");
  expect(await stateOf("run-one-place")).toBe("failed");
  for (const client of held) client.close();
}, 60_000);

it("at a terminal such a run stays, and the person hears which one it is and how to go on with it", async () => {
  const held = await fill();
  for (const client of held.splice(0, 3)) client.close();
  const words = ["run", "--mode", "plan", "Πες κάτι"];
  const { exit, err } = await shop.cli(words, { isTerminal: true, columns: 1_000 });
  for (const client of held) client.close();
  expect(exit).not.toBe(0);
  expect(err).toContain("ERR_TOO_MANY_CLIENTS");
  const [run] = (await shop.at.system.call("run.list", { limit: 1 })).runs;
  expect(run?.state).toBe("accepted");
  expect(err).toContain(`resume ${shortId({ run_id: run?.run_id ?? "" })}`);
}, 60_000);
