/**
 * One real `node --test` run in a folder, with a clean environment and under the egress guard (plan §13).
 * The host uses it for the agent's test runs and the acceptance check, the scorer for its own rerun.
 */
import { spawnSync } from "node:child_process";
import { egressChildEnv } from "../egress/guard.ts";
import { TestkitError } from "../errors.ts";

export interface NodeTestRun {
  /** True only when tests ran and all passed. Node also ends with 0 when it finds no test at all. */
  ok: boolean;
  status: number | null;
  passed: number;
  failed: number;
  stdout: string;
  stderr: string;
}

const TIMEOUT_MS = 120_000;

function count(report: string, word: "pass" | "fail"): number {
  return Number(new RegExp(`^# ${word} (\\d+)$`, "m").exec(report)?.[1] ?? 0);
}

export function runNodeTests(folder: string, env: Readonly<Record<string, string>>): NodeTestRun {
  const child = spawnSync(process.execPath, ["--test", "--test-reporter=tap"], {
    cwd: folder,
    env: { ...env, ...egressChildEnv({ allowLoopbackPorts: [] }, env) },
    encoding: "utf8",
    timeout: TIMEOUT_MS,
  });
  if (child.error !== undefined)
    throw new TestkitError("ERR_DEMO_TEST", `node --test did not run: ${child.error.message}`);
  const passed = count(child.stdout, "pass");
  const failed = count(child.stdout, "fail");
  return {
    ok: child.status === 0 && passed > 0 && failed === 0,
    status: child.status,
    passed,
    failed,
    stdout: child.stdout,
    stderr: child.stderr,
  };
}
