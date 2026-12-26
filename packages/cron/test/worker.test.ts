import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { decode } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanEnvironment, ProcessWorker, type Work, type WorkerRun } from "../src/worker.ts";

const PROGRAM = fileURLToPath(new URL("./support/worker.mjs", import.meta.url));
let folder: string;
/** What the tests started. A test that fails on its way leaves no program behind. */
const runs: WorkerRun[] = [];

beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "cron-work-")));
});
afterEach(async () => {
  for (const run of runs) run.stop();
  await Promise.all(runs.splice(0).map((run) => run.done));
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

function start(goal: string, stopGraceMs = 200, command = [process.execPath, PROGRAM]): WorkerRun {
  const worker = new ProcessWorker({
    command: command as [string, ...string[]],
    env: { APP_HOME: folder },
    stopGraceMs,
  });
  const contract = decode("TaskContract", {
    run_id: "run-1",
    session_id: "sess-1",
    project: { project_id: "proj-alpha", root: folder, display_name: "Άλφα" },
    base_revision: null,
    contract_revision: 1,
    goal,
    acceptance_checks: [
      { check_id: "c", kind: "model", description: "d", target: "t", required: true },
    ],
    mode: "plan",
    editable_scope: [],
    tool_classes: [],
    privacy: { local_only: true, allowed_providers: [] },
    caps: {},
  });
  const work: Work = {
    ...{ format: "cron_work/1", contract, model_profile: "small" },
    ...{ worktree: null, repo_root: folder },
  };
  const run = worker.start(work);
  runs.push(run);
  return run;
}

const isAlive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    // intentionally ignored: there is no such process
    return false;
  }
};

async function written(path: string): Promise<number> {
  await vi.waitFor(
    () => expect(existsSync(path) && readFileSync(path, "utf8")).toBeTruthy(),
    60_000,
  );
  return Number(readFileSync(path, "utf8"));
}

describe("the program of a job", () => {
  it("gets its task, works in the folder of the task, and says something", async () => {
    const { answer = "", code } = await start("work").done;
    expect(code).toBe(0);
    expect(JSON.parse(answer)).toMatchObject({ format: "cron_work/1", contract: { goal: "work" } });
    await expect(start("folder").done).resolves.toEqual({ code: 0, answer: folder });
  });

  it("sees no key of the person", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-of-the-person");
    vi.stubEnv("GIT_DIR", "/elsewhere");
    vi.stubEnv("NODE_OPTIONS", "");
    const { answer = "" } = await start("env").done;
    const seen = JSON.parse(answer) as Record<string, string>;
    expect(answer).not.toContain("sk-of-the-person");
    expect(seen).toMatchObject({ APP_HOME: folder, HARNESS_ORIGIN: "cron_run" });
    const known = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "TZ"];
    const more = Object.keys(seen).filter((name) => !known.includes(name));
    // The system itself adds the last one on macOS.
    expect(more.filter((name) => name !== "__CF_USER_TEXT_ENCODING").sort()).toEqual([
      "APP_HOME",
      "HARNESS_ORIGIN",
    ]);
    expect(cleanEnvironment({ PATH: "/bin", AWS_SECRET_ACCESS_KEY: "x" })).toEqual({
      PATH: "/bin",
    });
  });

  it("that crashes, talks nonsense or floods its output has no answer", async () => {
    await expect(start("crash").done).resolves.toEqual({ code: 3 });
    await expect(start("noise").done).resolves.toEqual({ code: 0 });
    await expect(start("flood").done).resolves.toEqual({ code: 0 });
  });

  it("says why it has begun no run, and how many questions had no answer; what nobody knows counts for nothing", async () => {
    const end = (said: object) => start(`says ${JSON.stringify(said)}`).done;
    await expect(end({ problem: "key" })).resolves.toEqual({ code: 0, problem: "key" });
    await expect(end({ answer: "έτοιμο", unanswered: 2 })).resolves.toEqual({
      ...{ code: 0, answer: "έτοιμο", unanswered: 2 },
    });
    await expect(end({ problem: "<b>other</b>", unanswered: -1, answer: 7 })).resolves.toEqual({
      code: 0,
    });
    await expect(end([1])).resolves.toEqual({ code: 0 });
  });

  it("that is not there ends too", async () => {
    await expect(start("work", 200, [join(folder, "nothing")]).done).resolves.toEqual({
      code: null,
    });
  });

  it("gives an answer of a length that a message can have", async () => {
    const { answer = "" } = await start("long").done;
    expect(answer).toHaveLength(20_000);
    // Half of a picture sign at the end would be no text, and the kernel takes no such message.
    const cut = (await start("picture").done).answer ?? "";
    expect(cut).toHaveLength(20_000);
    expect(cut.isWellFormed()).toBe(true);
  });

  it("does not keep the program alive that lets go of it, and goes on", async () => {
    const pidFile = join(folder, "pid");
    const starter = new URL("support/lets-go.mjs", import.meta.url).pathname;
    const { status, stderr } = spawnSync(process.execPath, [starter, PROGRAM, folder, pidFile], {
      ...{ encoding: "utf8", timeout: 60_000 },
    });
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    const pid = await written(pidFile);
    expect(isAlive(pid)).toBe(true);
    process.kill(pid, "SIGKILL");
  });

  it("is ended when it does not end by itself", async () => {
    const run = start(`stubborn ${join(folder, "pid")}`);
    const pid = await written(join(folder, "pid"));
    run.stop();
    run.stop();
    await expect(run.done).resolves.toEqual({ code: null });
    expect(isAlive(pid)).toBe(false);
    // After its end, a stop does nothing.
    run.stop();
  });

  it("takes what it started with it", async () => {
    const { answer } = await start(`child ${join(folder, "pid")}`).done;
    expect(answer).toBe("the worker is done");
    const pid = await written(join(folder, "pid"));
    await vi.waitFor(() => expect(isAlive(pid)).toBe(false), 60_000);
    expect(existsSync(join(folder, "pid.alone"))).toBe(false);
  });
});
