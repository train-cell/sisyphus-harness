/**
 * A job that runs a command and asks no model, over the real kernel, the real sandbox and the lasting program with its worker programs. Its end
 * and what it printed stand in the history of the job.
 */
import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import type { ContractTypes } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { says, text } from "../../runtime/test/support/replay.ts";
import { OwnerRules } from "../../tools/test/support/rules.ts";
import { saidByCommand } from "../src/work/job-command.ts";
import { type DaemonProcess, startDaemon } from "./support/daemon-process.ts";
import { Workshop } from "./support/workshop.ts";

type Execution = ContractTypes["CronExecution"];

let shop: Workshop;
let daemon: DaemonProcess | undefined;

beforeEach(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("κανείς δεν ρωτά"))]);
  // No model is set up: a job of this kind needs none.
  rmSync(join(shop.at.home, "config/models.json"));
  daemon = await startDaemon(shop.env);
});
afterEach(async () => {
  await daemon?.kill();
  daemon = undefined;
  await shop.close();
});

/** Makes the job with the yes of a person at the terminal, and asks for one run of it now. */
async function begun(...words: string[]): Promise<string> {
  const list = async () => (await shop.at.system.call("cron.list", { limit: 10 })).items;
  const before = new Set((await list()).map((job) => job.job_id));
  const said = await shop.cli(["cron", "command", "every day at 5", ...words], {
    ...{ isTerminal: true, replies: [["Save this job?", "y"]] },
  });
  expect(said, said.err).toMatchObject({ exit: 0 });
  const job_id = (await list()).find((job) => !before.has(job.job_id))?.job_id ?? "";
  expect(await shop.cli(["cron", "run", job_id])).toMatchObject({ exit: 0 });
  return job_id;
}

async function endOf(job_id: string): Promise<Execution> {
  for (;;) {
    const [row] = await shop.at.system.call("cron.history", { job_id, limit: 1 });
    if (row !== undefined && row.status !== "running") return row;
    if (daemon?.child.exitCode !== null) throw new Error(`the program ended: ${daemon?.log()}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}
const isAtWork = async () => {
  const { runs } = await shop.at.system.call("run.list", { origin_id: "cron_run", limit: 1 });
  return runs[0]?.state === "running";
};
const runOf = ({ exec_id }: Execution) =>
  shop.at.system.call("run.get", { run_id: `run-${exec_id}` });

describe("a job that runs a command", () => {
  it("runs it in the project without a model, and its end and its words are in the history and go out to nobody", async () => {
    writeFileSync(shop.inProject("a.txt"), "ένα\nδύο\n");
    const job_id = await begun("--", "cat a.txt");
    const row = await endOf(job_id);
    expect(row).toMatchObject({
      ...{ status: "succeeded", delivery_status: "not_requested", tokens_used: 0 },
      summary: { text: expect.stringMatching(/^\[exit 0, [\d.]+ s\]\nένα\nδύο$/) },
    });
    const run = await runOf(row);
    expect(run).toMatchObject({
      ...{ state: "succeeded", contract: { goal: "! cat a.txt", tool_classes: ["shell"] } },
      receipt: { usage: { input_uncached_tokens: 0, output_tokens: 0 } },
    });
    // It belongs to the calendar, and no request to a model stands in its record.
    const { runs } = await shop.at.system.call("run.list", { origin_id: "cron_run", limit: 10 });
    expect(runs.map(({ run_id }) => run_id)).toEqual([run.run_id]);
    const { events } = await shop.at.system.call("run.events", { run_id: run.run_id, limit: 200 });
    const phases = events
      .map(({ payload }) => payload.phase)
      .filter((phase) => phase !== undefined);
    expect(phases).toContain("person_command");
    expect(phases).not.toContain("context");
    const history = await shop.cli(["cron", "history", job_id]);
    expect(history.out).toMatch(/done {2}\[exit 0, [\d.]+ s\] ένα δύο/);
  });

  it("that ends with an error has failed, and the history says with which one and what it printed", async () => {
    const row = await endOf(await begun("--", "ls no-such-file"));
    expect(row).toMatchObject({ status: "failed", summary: { reason: "command" } });
    const { text } = row.summary as { text: string };
    expect(text).toContain("did not finish: its command ended with an error");
    expect(text).toMatch(/\n\[exit [1-9]\d*, [\d.]+ s\]\n.*no-such-file/);
  });

  it("of a long output tells the last part, in whole lines, and the record of its run has the same words for the next scheduler", async () => {
    const lines = Array.from({ length: 2_000 }, (_, at) => `γραμμή ${at + 1}`);
    writeFileSync(shop.inProject("long.txt"), `${lines.join("\n")}\n`);
    const row = await endOf(await begun("--", "cat long.txt"));
    const { text: told } = row.summary as { text: string };
    const [head = "", cut, ...rest] = told.split("\n");
    expect([head, cut]).toEqual([expect.stringMatching(/^\[exit 0, [\d.]+ s\]$/), "[…]"]);
    expect(rest).toEqual(lines.slice(-rest.length));
    expect(rest.join("\n").length).toBeGreaterThan(1_300);
    // A scheduler that takes over a run finds no worker that could tell it.
    expect(await saidByCommand(shop.at.system, await runOf(row))).toBe(told);
  });

  it("changes nothing of the project in a copy of its own: what it wrote waits as a patch", async () => {
    new OwnerRules(shop.at.home).command("allow", ["touch"]);
    const row = await endOf(await begun("--mode", "worktree", "--", "touch new.txt"));
    expect(row).toMatchObject({ status: "succeeded", summary: { changes: { files: 1 } } });
    expect(existsSync(shop.inProject("new.txt"))).toBe(false);
    const { contract } = await runOf(row);
    expect(contract.project.root).not.toBe(shop.root);
  });

  it("whose project is gone says so, and not that its program stopped", async () => {
    const job_id = await begun("--", "cat a.txt");
    await endOf(job_id);
    renameSync(shop.root, `${shop.root}-gone`);
    await shop.cli(["cron", "run", job_id], { cwd: shop.at.home });
    let row = await endOf(job_id);
    while (row.status === "succeeded") row = await endOf(job_id);
    expect(row).toMatchObject({
      status: "failed",
      summary: {
        reason: "project",
        text: expect.stringContaining("project is not there any more"),
      },
    });
  });

  it("goes on when the lasting program ends in its middle, and the next one says how it went", async () => {
    new OwnerRules(shop.at.home).command("allow", ["sleep"]);
    for (const [file, end] of [
      ["a.txt", { status: "succeeded" }],
      ["no-such-file", { status: "failed", summary: { reason: "command" } }],
    ] as const) {
      const job_id = await begun("--mode", "worktree", "--", `cat ${file}; sleep 2; cat ${file}`);
      while (!(await isAtWork())) await pause(50);
      await daemon?.kill();
      daemon = await startDaemon(shop.env);
      const row = await endOf(job_id);
      expect(row).toMatchObject(end);
      expect((row.summary as { text: string }).text).toMatch(
        file === "a.txt"
          ? /^\[exit 0, [\d.]+ s\]\nένα\nένα$/u
          : /\n\[exit 1, [\d.]+ s\]\n(cat: .*){2}/su,
      );
    }
  });

  it("is held to the rules of the moment at which it runs, and not to those of the yes", async () => {
    const job_id = await begun("--", "git status");
    await endOf(job_id);
    new OwnerRules(shop.at.home).command("deny", ["git", "status"]);
    expect(await shop.cli(["cron", "run", job_id])).toMatchObject({ exit: 0 });
    let row = await endOf(job_id);
    while (row.status === "succeeded") row = await endOf(job_id);
    expect(row).toMatchObject({ status: "failed", summary: { reason: "command" } });
  });
});
