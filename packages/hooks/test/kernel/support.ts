/** A real kernel, a project, and hooks that the owner has approved in its home. */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FeatureFlag, RunGrant, TaskContract } from "@harness/runtime";
import {
  type RunningKernel,
  removeHomes,
  stopKernelAt,
} from "../../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome, submit } from "../../../runtime/test/support/kernel-run.ts";
import { approveHook } from "../../src/approvals.ts";
import { type ConnectedHooks, type ConnectOptions, connectHooks } from "../../src/connect.ts";
import type { HookManifest } from "../../src/events.ts";
import type { HookProblem } from "../../src/hooks.ts";
import type { ActionRequest, HookInput } from "../../src/rights.ts";
import { ruleText, withRule } from "../../src/rule.ts";
import { readHook } from "../../src/source.ts";
import { AT, newFolder, removeFolders, writeHook } from "../support/folder.ts";
import { inputOf } from "../support/world.ts";
import { PERL } from "./stand-in.ts";

/** The words of all processes of a busy computer are more than the usual megabyte, and a part of them would hide one. */
const ALL_PROCESSES = 64 * 1024 * 1024;

export interface Scene extends KernelHome {
  readonly project: string;
  /** Where the hooks of this scene lie. */
  readonly folder: string;
  readonly problems: HookProblem[];
}

const open: ConnectedHooks[] = [];

export async function scene(): Promise<Scene> {
  const at = await kernelHome();
  mkdirSync(join(at.home, "config"), { recursive: true, mode: 0o700 });
  return { ...at, project: newFolder(), folder: newFolder(), problems: [] };
}

/** Every command ends with its kernel, and only then the folders go. */
export async function endScene(at: Scene | undefined): Promise<void> {
  closeHooks();
  if (at !== undefined) {
    at.system.close();
    at.owner.close();
    await stopKernelAt(at.home);
    await exited(at.kernel);
  }
  await removeHomes();
  removeFolders();
}

const exited = (kernel: RunningKernel) => kernel.exited;

export function closeHooks(): void {
  for (const one of open.splice(0)) one.close();
}

export const flags = (value: boolean): FeatureFlag[] => [
  {
    flag_id: "hooks.enabled",
    model_id: "*",
    value: { kind: "switch", value },
    default_value: { kind: "switch", value: false },
    proven_benefit: false,
    times_fired_30d: 0,
    updated_at: AT,
  },
];

/** A path is read or changed, a command runs in the sandbox. */
export async function requestsOf({ tool_class, arguments: given }: HookInput) {
  const values = given as { path?: string; command?: string };
  const request: ActionRequest =
    values.command === undefined
      ? {
          permission: tool_class === "read" ? "fs_read" : "fs_write",
          tool_class: tool_class ?? "edit",
          paths: [values.path ?? ""],
        }
      : { permission: "process_exec", tool_class: "shell", command: { shell: values.command } };
  return [request];
}

let count = 0;

export async function runOf(
  at: Scene,
  extra: Partial<TaskContract> = {},
): Promise<{ contract: TaskContract; grant: RunGrant }> {
  count += 1;
  return submit(at.system, `hooked-${count}`, {
    project: { project_id: "demo", root: at.project, display_name: "Δοκιμή" },
    tool_classes: ["read", "edit", "shell"],
    ...extra,
  });
}

/** The hooks of a run as a surface connects them. The run stands still, so it takes no worker. */
export async function hooksFor(
  at: Scene,
  run: RunGrant["run"],
  extra: Partial<ConnectOptions> = {},
): Promise<ConnectedHooks> {
  const connected = await connectHooks({
    appHome: at.home,
    folders: [at.folder],
    run,
    modelId: "replay-model",
    providerId: "local-replay",
    flags: flags(true),
    misfit: () => null,
    requestsOf,
    onProblem: (problem) => at.problems.push(problem),
    ...extra,
  });
  if (connected === null) throw new Error("the flag is on, so there are hooks");
  open.push(connected);
  return connected;
}

/** A hook of the product with more time, because the computer of a test has other work too. */
export async function approveDefault(at: Scene, name: string): Promise<void> {
  const place = fileURLToPath(new URL(`../../../../defaults/hooks/${name}/`, import.meta.url));
  const manifest = JSON.parse(readFileSync(join(place, "hook.json"), "utf8"));
  const script = readFileSync(join(place, "guard.mjs"), "utf8");
  await approveScript(at, name, { ...manifest, timeout_ms: 20_000 }, script);
}

export async function approveScript(
  at: Scene,
  id: string,
  extra: Partial<HookManifest>,
  script: string,
): Promise<void> {
  const place = writeHook(at.folder, id, { timeout_ms: 20_000, ...extra }, script);
  await approveHook(at.home, await readHook(place), AT);
}

/** The stand-in, with the rule that its owner has written by hand. `mark` shows its processes in a list. */
export async function approveStandIn(
  at: Scene,
  id: string,
  mark: string,
  extra: Partial<HookManifest> = {},
): Promise<void> {
  const command = ["/usr/bin/perl", "-e", PERL, mark];
  const place = writeHook(at.folder, id, { timeout_ms: 20_000, ...extra, command }, null);
  await approveHook(at.home, await readHook(place), AT);
  const rules = join(at.home, "config", "rules.toml");
  let text: string | null = null;
  try {
    text = readFileSync(rules, "utf8");
  } catch {
    // intentionally ignored: the first rule makes the file
  }
  writeFileSync(rules, withRule(text, `by-hand-${mark}`, ruleText(`by-hand-${mark}`, command)), {
    mode: 0o600,
  });
}

/** The processes with a mark in their arguments. */
export function processesOf(mark: string): string[] {
  const { stdout } = spawnSync("/bin/ps", ["-Axo", "pid=,args="], {
    encoding: "utf8",
    maxBuffer: ALL_PROCESSES,
  });
  return stdout.split("\n").filter((line) => line.includes(mark));
}

/** A name that no other process has. */
export const mark = () => `mark-${process.pid}-${Math.random().toString(36).slice(2)}`;

export const about = (run: RunGrant["run"], extra: Partial<HookInput>): HookInput => ({
  ...inputOf(),
  session_id: run.session_id,
  run_id: run.run_id,
  ...extra,
});
