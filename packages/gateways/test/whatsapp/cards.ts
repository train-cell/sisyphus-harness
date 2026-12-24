/**
 * Real approval cards for the tests: a run in the real kernel, and the question that the kernel asks a person about one shell command. The
 * run is the one that `run.submit` makes from a contract; nothing of the kernel is replaced (plan §19.5). The project is a folder of the test.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { submit } from "../../../runtime/test/support/kernel-run.ts";
import type { TestHome } from "../support/kernel.ts";

export interface MadeCard {
  readonly approval_id: string;
  readonly short_code: string;
  readonly run_id: string;
  readonly command: string;
  /** The lease of the run, as the kernel gave it: a command of the run is run with it. */
  readonly lease_epoch: number;
  /** The folder of the project: the command of the question works in it. */
  readonly root: string;
}

let made = 0;

/** A new run in a project of its own, and the question of the kernel about one command of it. `lifeMs` makes the question short-lived. */
export async function makeCard(
  home: TestHome,
  command = "cp a b",
  lifeMs?: number,
): Promise<MadeCard> {
  made += 1;
  const root = join(dirname(home.home), `project-${made}`);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "a"), "κείμενο");
  const run_id = `run-card-${made}`;
  // The session that `submit` makes is in the project `demo`, so the run is in that project too.
  const { grant } = await submit(home.system, run_id, {
    project: { project_id: "demo", root, display_name: "Δοκιμή" },
    mode: "ask",
    tool_classes: ["read", "shell"],
  });
  const created = await home.system.call("trust.approval_create", {
    run_id,
    lease_epoch: grant.run.lease_epoch,
    request: { permission: "process_exec", tool_class: "shell", command: { shell: command } },
    ...(lifeMs === undefined ? {} : { life_ms: lifeMs }),
  });
  return {
    approval_id: created.approval.approval_id,
    short_code: created.short_code,
    run_id,
    command,
    lease_epoch: grant.run.lease_epoch,
    root,
  };
}
