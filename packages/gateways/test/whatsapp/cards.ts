/**
 * Real approval cards for the tests: a run in the real kernel, and the question that the kernel asks a person about one shell command. The
 * run is the one that `run.submit` makes from a contract; nothing of the kernel is replaced (plan §19.5). The project is a folder of the test.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CronService, SystemClock } from "@harness/cron";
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

/** The question of the kernel before a run writes one file. */
export async function askToWrite(
  home: Pick<TestHome, "home" | "system">,
  name: string,
  text: string,
): Promise<Pick<MadeCard, "approval_id" | "short_code" | "root">> {
  made += 1;
  const root = join(dirname(home.home), `project-${made}`);
  mkdirSync(root, { recursive: true });
  const { grant } = await submit(home.system, `run-card-${made}`, {
    project: { project_id: "demo", root, display_name: "Δοκιμή" },
    mode: "ask",
    tool_classes: ["read", "edit"],
  });
  const after_sha256 = createHash("sha256").update(text).digest("hex");
  const { approval, short_code } = await home.system.call("trust.approval_create", {
    run_id: `run-card-${made}`,
    lease_epoch: grant.run.lease_epoch,
    request: {
      permission: "fs_write",
      tool_class: "edit",
      paths: [join(realpathSync(root), name)],
    },
    change: {
      tool: "write",
      files: [{ before_sha256: null, after_sha256, edit: { at: 0, gone: 0, text } }],
    },
  });
  return { approval_id: approval.approval_id, short_code, root };
}

/** The question of the kernel about a job that a run of the person has proposed: one that only sends its text, or one that works. */
export async function proposeJob(
  home: Pick<TestHome, "home" | "system">,
  kind: "remind" | "task",
): Promise<Pick<MadeCard, "approval_id" | "short_code">> {
  made += 1;
  const root = join(dirname(home.home), `project-${made}`);
  mkdirSync(root, { recursive: true });
  const project = { project_id: "demo", root, display_name: "Δοκιμή" };
  const format = "cron_blueprint/1";
  const { grant } = await submit(home.system, `run-card-${made}`, {
    ...{ project, mode: "accept_edits", tool_classes: ["read", "cron"] },
  });
  const { contract, lease_epoch } = grant.run;
  const calendar = new CronService({
    call: home.system.call.bind(home.system),
    clock: new SystemClock(),
    origin: "user",
  });
  const wish = calendar.propose({
    ...{ name: `δουλειά ${made}`, text: "κάθε μέρα στις 8", timezone: "Europe/Athens" },
    does:
      kind === "remind"
        ? { format, kind, text: "Πάρε το φάρμακο" }
        : {
            ...{ format, kind, project, goal: "Πες μου τι άλλαξε", mode: "plan" },
            ...{ model_profile: "route-1", editable_scope: [], tool_classes: ["read"] },
            ...{ privacy: contract.privacy, deadline_minutes: 10 },
            caps: { max_tokens: 1000, max_cost_usd: 0 },
            acceptance_checks: [
              {
                ...{ check_id: "answer", kind: "person", description: "read it" },
                ...{ target: "answer", required: false },
              },
            ],
          },
  });
  const { approval, short_code } = await calendar.ask(wish, {
    ...{ run_id: contract.run_id, lease_epoch },
  });
  return { approval_id: approval.approval_id, short_code };
}
