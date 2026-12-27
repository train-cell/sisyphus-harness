/**
 * Real approval cards for the tests: a run in the real kernel, and the question that the kernel asks a person about one shell command. The
 * run is the one that `run.submit` makes from a contract; nothing of the kernel is replaced (plan §19.5). The project is a folder of the test.
 */
import { execFileSync } from "node:child_process";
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

/** Commits everything of a folder with the real git: the base revision of the project is then this commit. */
export function commitAll(root: string, message: string): void {
  const identity = ["-c", "user.name=test", "-c", "user.email=test@example.invalid"];
  execFileSync("git", ["-C", root, "add", "-A"]);
  execFileSync("git", ["-C", root, ...identity, "commit", "-q", "-m", message]);
}

/**
 * A new run in a project of its own, and the question of the kernel about one command of it. `lifeMs` makes the question short-lived. With
 * `git`, the project is a git repository with one commit, so that the question is bound to a base revision.
 */
export async function makeCard(
  home: Pick<TestHome, "home" | "system">,
  command = "cp a b",
  lifeMs?: number,
  options: { readonly git?: boolean } = {},
): Promise<MadeCard> {
  made += 1;
  const root = join(dirname(home.home), `project-${made}`);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "a"), "κείμενο");
  if (options.git === true) {
    execFileSync("git", ["-C", root, "init", "-q"]);
    commitAll(root, "the project");
  }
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
