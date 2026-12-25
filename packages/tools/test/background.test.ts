/** Background jobs of the model, with the real kernel and the real sandbox: a job starts and its turn goes on, it is listed and read,
 * it is stopped, and its end is in the line of its session once, in the form that the runtime reads. */
import { SessionMessages } from "@harness/runtime";
import { afterEach, describe, expect, it } from "vitest";
import { removeFolders, world } from "./support/world.ts";

afterEach(removeFolders);

const WAITS = "$| = 1;\nprint qq(began\\n);\nsleep 30;\n";

/** Asks again until the answer is right, for a job that needs a moment to print or to end. */
async function until(check: () => Promise<boolean>, ms = 15_000): Promise<void> {
  const stop = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > stop) throw new Error("it did not happen in time");
    await new Promise((done) => setTimeout(done, 100));
  }
}

describe("background jobs", () => {
  it("a command in the background starts a job, and its turn goes on at once", async () => {
    const { call: direct, rules, system, grant } = await world({ files: { "wait.pl": WAITS } });
    rules.command("allow", ["perl", "wait.pl"]);
    // The job tool is on the shelf, as run_status is: the model loads it, then calls it by tool_search.
    await direct("tool_search", { load: ["job"] });
    const job = (arguments_: object) =>
      direct("tool_search", { call: "job", arguments: arguments_ });
    const began = Date.now();
    const started = await direct("bash", { command: "perl wait.pl", background: true });
    const id = /\[job (\S+) started/.exec(started.text)?.[1] ?? "";
    expect({ ok: started.ok, found: id !== "" }).toEqual({ ok: true, found: true });
    expect(Date.now() - began).toBeLessThan(10_000);

    expect((await job({ action: "list" })).text).toContain(`${id} running`);
    await until(async () => (await job({ action: "read", job_id: id })).text.includes("began"));

    const stopped = await job({ action: "stop", job_id: id });
    expect(stopped.text).toContain(`job ${id} is being stopped`);
    const session_id = grant.run.session_id;
    await until(async () => {
      const [found] = await system.call("jobs.list", { session_id, limit: 5 });
      return found?.state === "ended";
    });

    // Its end is in the line of the session, once, in the form that the runtime reads.
    const waiting = await new SessionMessages(system, session_id).waiting();
    const told = waiting.filter((message) => message.kind === "job");
    expect(told.map((message) => message.kind === "job" && message.job.jobId)).toEqual([id]);
    expect(told[0]?.text).toContain(`The background job ${id} was stopped`);
    expect((await job({ action: "list" })).text).toMatch(new RegExp(`${id} ended .*\\(stopped\\)`));
  });
});
