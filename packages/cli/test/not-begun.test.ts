/** A run is there before the program that works on it. When that program fails before its first step, the run ends, and nobody waits for it. */
import { KernelClient } from "@harness/protocol";
import { KernelRunStore } from "@harness/runtime";
import { afterAll, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { readModels } from "../src/models/settings.ts";
import { shortId } from "../src/runs.ts";
import { begin, type Job } from "../src/work/begin.ts";
import { checksFor } from "../src/work/checks.ts";
import { WORKER } from "../src/work/detach.ts";
import { projectAt } from "../src/work/project.ts";
import { chooseForRun } from "../src/work/route.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έγινε."))]);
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
  const held: KernelClient[] = [];
  const { system, home } = shop.at;
  const { max_clients, clients } = await system.call("kernel.resource_status", {});
  for (let free = max_clients - clients; free > 0; free -= 1)
    held.push(await KernelClient.connect({ appHome: home, as: "system" }));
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
  const { exit, err } = await works({ ...job, model: "replay/no-such-model" });
  expect(exit).not.toBe(0);
  expect(err).not.toContain("It never began");
  expect(await stateOf("run-has-begun")).toBe("running");
  await store.close();
}, 60_000);
