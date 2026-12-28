/**
 * The program of a job by itself (plan §13, H9), with the line that the scheduler sends and without one: when it begins no run, and what it waits
 * for. The whole way from the clock to the chat is in job-worker.test.ts.
 */
import { statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contractOf } from "../../runtime/test/support/contract.ts";
import { submit } from "../../runtime/test/support/kernel-run.ts";
import { says, text } from "../../runtime/test/support/replay.ts";
import { checksFor } from "../src/work/checks.ts";
import { profileOf } from "../src/work/job-model.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
});
afterAll(() => shop.close());

const project = () => ({ project_id: "alone", root: shop.root, display_name: "έργο" });

/** The worker gets one line and says one line. */
async function work(name: string, model: string): Promise<{ exit: number; said: unknown }> {
  const contract = contractOf({
    ...{ run_id: `run-${name}`, session_id: `sess-${name}`, project: project() },
    ...{ goal: "Πες κάτι", mode: "plan", editable_scope: [], tool_classes: ["read"] },
    acceptance_checks: checksFor("plan", [], null),
    privacy: { local_only: true, allowed_providers: ["replay"] },
    caps: { max_tokens: 50_000, max_turns: 3 },
  });
  const line = {
    ...{ format: "cron_work/1", contract, model_profile: profileOf(model) },
    ...{ worktree: null, repo_root: shop.root },
  };
  const words = ["daemon", "worker", "--json"];
  const { exit, out } = await shop.cli(words, { input: `${JSON.stringify(line)}\n` });
  return { exit, said: out === "" ? null : JSON.parse(out) };
}
const runs = async () => (await shop.at.system.call("run.list", { limit: 50 })).runs;

describe("the program of a job", () => {
  it("waits while the computer has no place for one more run, and begins when there is one", async () => {
    shop.sensors("busy");
    const holder = (await submit(shop.at.system, "run-holder", { project: project() })).grant.run;
    const working = work("waits", "replay/replay-model");
    await new Promise((done) => setTimeout(done, 3_000));
    expect((await runs()).map(({ run_id }) => run_id)).toEqual([holder.run_id]);
    await shop.at.system.call("run.cancel", { run_id: holder.run_id, command_id: "holder-ends" });
    shop.sensors("idle");
    expect(await working).toEqual({ exit: 0, said: { answer: "Έτοιμο.", unanswered: 0 } });
    // What it noted is about the project of the person, so nobody else on this computer reads it.
    const log = statSync(join(shop.at.home, "logs", "run-waits.log"));
    expect(log.mode & 0o777).toBe(0o600);
  });

  it("begins no run when its words must stay here and its model is somewhere else now", async () => {
    const far = {
      ...{ id: "replay", dialect: "openai", base_url: "https://models.example.com/v1" },
      models: [{ id: "replay-model", context_window: 128_000, max_output_tokens: 4_096 }],
    };
    shop.models({ default: "replay/replay-model", providers: [far] });
    const before = await runs();
    expect(await work("stays", "replay/replay-model")).toEqual({
      exit: 6,
      said: { problem: "privacy" },
    });
    expect(await runs()).toEqual(before);
  });
});
