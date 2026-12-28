/** `job` with the action watch (M1.5 §7.6): the model names a background job and the words to look for in its new lines. The run is what
 * reads the lines between two calls of the model; here the tool only hands the words over, and the test sees what it hands over. */
import { afterEach, describe, expect, it } from "vitest";
import type { JobWatching } from "../src/core/job-tool.ts";
import { removeFolders, world } from "./support/world.ts";

afterEach(removeFolders);

const WAITS = "$| = 1;\nprint qq(began\\n);\nsleep 30;\n";

/** stands in: the run's own watch, which keeps the words and reads the lines between two calls; this test only sees the call. */
function recording(): JobWatching & { readonly calls: [string, readonly string[]][] } {
  const calls: [string, readonly string[]][] = [];
  return {
    calls,
    async watch(jobId, words) {
      calls.push([jobId, words]);
      return { ok: true, text: `watching job ${jobId} for ${words.join(", ")}` };
    },
  };
}

async function startJob(direct: (name: string, values: object) => Promise<{ text: string }>) {
  const started = await direct("bash", { command: "perl wait.pl", background: true });
  return /\[job (\S+) started/.exec(started.text)?.[1] ?? "";
}

describe("a job is watched for words", () => {
  it("the watch hands the job and its words to the run, split by commas and trimmed", async () => {
    const watching = recording();
    const { call: direct, rules } = await world({
      files: { "wait.pl": WAITS },
      jobWatch: watching,
    });
    rules.command("allow", ["perl", "wait.pl"]);
    await direct("tool_search", { load: ["job"] });
    const id = await startJob(direct);
    const outcome = await direct("tool_search", {
      call: "job",
      arguments: { action: "watch", job_id: id, watch: " ERROR, failed ,, " },
    });
    expect(watching.calls).toEqual([[id, ["ERROR", "failed"]]]);
    expect(outcome.ok).toBe(true);
    expect(outcome.text).toContain(`watching job ${id} for ERROR, failed`);
  });

  it("words that are only commas and spaces are refused, and no watch is set", async () => {
    const watching = recording();
    const { call: direct, rules } = await world({
      files: { "wait.pl": WAITS },
      jobWatch: watching,
    });
    rules.command("allow", ["perl", "wait.pl"]);
    await direct("tool_search", { load: ["job"] });
    const id = await startJob(direct);
    const outcome = await direct("tool_search", {
      call: "job",
      arguments: { action: "watch", job_id: id, watch: " , , " },
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.code).toBe("ERR_TOOL_ARGUMENTS");
    expect(outcome.text).toContain("a watch needs at least one word");
    expect(watching.calls).toEqual([]);
  });

  it("a watch without the job it watches is refused before anything is set", async () => {
    const watching = recording();
    const { call: direct } = await world({ jobWatch: watching });
    await direct("tool_search", { load: ["job"] });
    const outcome = await direct("tool_search", {
      call: "job",
      arguments: { action: "watch", watch: "ERROR" },
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.code).toBe("ERR_TOOL_ARGUMENTS");
    expect(outcome.text).toContain("needs the job_id of the job");
    expect(watching.calls).toEqual([]);
  });

  it("a run that does not read its messages says that the job cannot be watched in it", async () => {
    const { call: direct, rules } = await world({ files: { "wait.pl": WAITS } });
    rules.command("allow", ["perl", "wait.pl"]);
    await direct("tool_search", { load: ["job"] });
    const id = await startJob(direct);
    const outcome = await direct("tool_search", {
      call: "job",
      arguments: { action: "watch", job_id: id, watch: "ERROR" },
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain("cannot be watched in this run");
  });
});
