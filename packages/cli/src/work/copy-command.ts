/**
 * `$APP_HOME/config/worktrees.json`: a command of the person that gets each new copy of a project ready, for example one that links its packages
 * (plan §1.4, H12 `--mode worktree`). A copy has only what stands in a commit. The command is a run of its own with no model, in the sandbox and
 * under the same rules and questions as every command, and a project cannot name one.
 */
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { ASIDE } from "@harness/runtime";
import { oneLine, visible } from "@harness/tools";
import { Interrupted, PersonNeeded, Refused, UsageError } from "../errors.ts";
import type { KernelDoor } from "../kernel.ts";
import { realAt } from "../look-at.ts";
import { ownSettings } from "../private-file.ts";
import { hung, type Look } from "../show/look.ts";
import type { Sitting } from "./approver.ts";
import { sittingIn } from "./attend.ts";
import { type Copy, dropFilled } from "./copy.ts";
import { personCommand } from "./person-command.ts";

export const COPIES_FILE = "config/worktrees.json";
const MOST_BYTES = 64 << 10;
/** The most that a command may take (`bash`). Whoever installs packages needs more than a question of a model. */
const SECONDS = 600;
const MOST_SHOWN = 2_000;

export interface Places {
  /** The project of the person: its folder is the name in the file. */
  readonly home: string;
  /** Where git has made the copy from. It can be a copy itself. */
  readonly from: string;
}

export interface Around {
  readonly kernel: Pick<KernelDoor, "appHome" | "system" | "owner">;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly look: Look;
  /** Null: nobody sits here, so nothing is allowed that the rules would ask about. */
  readonly sitting: Sitting | null;
  readonly note: (text: string) => void;
  readonly signal: AbortSignal;
}

/** What a command of the terminal gives it. */
export const aroundIn = (surface: Parameters<typeof sittingIn>[0]): Around => ({
  ...{
    kernel: surface.kernel,
    env: surface.io.env,
    look: surface.look,
    signal: surface.io.interrupted,
  },
  sitting: sittingIn(surface, { endText: () => undefined }),
  note: (text) => surface.output.note(surface.look.quiet(hung(`· ${text}`, surface.look.width))),
});

/** The command for the copies of the project in `root`, or null. */
export async function copyCommand(
  appHome: string,
  root: string,
  env: Around["env"],
): Promise<string | null> {
  const found = await ownSettings(appHome, COPIES_FILE, MOST_BYTES);
  const here = await realAt(root);
  for (const [folder, command] of Object.entries(found ?? {})) {
    const whole = folder.replace(/^~(?=\/|$)/, () => env.HOME ?? homedir());
    if (!isAbsolute(whole))
      throw new UsageError(
        `${COPIES_FILE} cannot be read: "${oneLine(folder, 200)}" is no whole path of a project`,
      );
    if (typeof command !== "string" || command.trim() === "")
      throw new UsageError(
        `${COPIES_FILE} cannot be read: beside ${oneLine(folder, 200)} stands no command`,
      );
    if (resolve(whole) === resolve(root) || (await realAt(whole)) === here) return command.trim();
  }
  return null;
}

/**
 * Runs the command of the project in its new copy. When it does not come to a good end, the copy goes again and this throws: a run that began in
 * half a copy would look for its mistake in the work. False: the project has no such command, and the copy is as git has made it.
 */
export async function getReady(
  copy: Copy,
  { home, from }: Places,
  around: Around,
): Promise<boolean> {
  try {
    const command = await copyCommand(around.kernel.appHome, home, around.env);
    if (command !== null) await run(command, copy, home, around);
    return command !== null;
  } catch (error) {
    await dropFilled(from, copy);
    throw error;
  }
}

async function run(
  command: string,
  { project, folder, branch }: Copy,
  home: string,
  { kernel, look, sitting, note, signal }: Around,
): Promise<void> {
  note(`the copy gets ready (${COPIES_FILE}): ${oneLine(command, 300)}`);
  const system = await kernel.system();
  // A conversation of its own that no list shows: the one of the person is about their task.
  const { session_id } = await system.call("ledger.session_create", {
    ...{ session_id: `${ASIDE}${randomUUID().replaceAll("-", "")}`, surface: "tui" },
    ...{ mode: "accept_edits", model_profile: "none", project_id: project.ref.project_id },
    ...{ repo_root: home, worktree_path: folder, git_branch: branch },
  });
  const done = await personCommand({
    ...{ system, owner: () => kernel.owner(), appHome: kernel.appHome },
    ...{ sessionId: session_id, project: project.ref, mode: "accept_edits", scope: ["."] },
    ...{ command, tell: false, sitting, look, note, patienceMs: 0, signal, seconds: SECONDS },
  });
  if (done.ok) return;
  note(visible(done.text).trim().slice(-MOST_SHOWN));
  const text = `the command for a new copy did not come to its end (${COPIES_FILE}), so the run did not begin`;
  if (signal.aborted) throw new Interrupted(text);
  if (done.isUnanswered) throw new PersonNeeded(text);
  // The code says whether somebody said no or the command itself failed, and the exit codes know both.
  throw new Refused(done.code ?? "ERR_UNAVAILABLE", text);
}
