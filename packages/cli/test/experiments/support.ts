/**
 * An attempt as the Arena makes one, and experiments of a test's own, so that the arm program can be run alone. The arm, the kernel and the
 * program are real processes. stands in: the played model, for a real one, which would cost money and leave this computer.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Account } from "../../../../evals/experiments/lib/account.ts";
import { digestOf } from "../../../../evals/experiments/lib/recording.ts";
import { kernelBinary, kernelsOf } from "../../../protocol/test/client/support/real-kernel.ts";

const EXPERIMENTS = resolve(fileURLToPath(import.meta.url), "../../../../../evals/experiments");
const made: string[] = [];

export function folder(prefix: string): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.push(path);
  return path;
}

export function removeFolders(): void {
  for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true });
}

const PRICE = {
  ...{ input_per_mtok: 1, cached_input_per_mtok: 0.1, output_per_mtok: 4 },
  as_of: "2026-12-24",
};
const PLAYED = { context_window: 64_000, max_output_tokens: 4_096, price: PRICE };

export interface OwnExperiment {
  readonly prompt: string;
  /** By the ID of the model. */
  readonly turns: Readonly<Record<string, readonly unknown[]>>;
  readonly arms: Readonly<Record<string, object>>;
  readonly task?: object;
  readonly played?: object;
}

/** A folder like `evals/experiments`, with the one experiment `e1` and its one task `t`. */
export function experiments({
  prompt,
  turns,
  arms,
  task = {},
  played = {},
}: OwnExperiment): string {
  const here = folder("ex-");
  const models = Object.keys(turns);
  const files = {
    "models.json": { models: Object.fromEntries(models.map((id) => [id, PLAYED])) },
    "e1/experiment.json": {
      played: { models, ...played },
      arms: Object.fromEntries(Object.entries(arms).map(([name, setup]) => [name, { setup }])),
      tasks: { t: task },
    },
    "e1/played/t.json": {
      ...{ format: "played_task/1", task: "t", prompt_sha256: digestOf(prompt) },
      models: turns,
    },
  };
  for (const [name, value] of Object.entries(files)) {
    mkdirSync(dirname(join(here, name)), { recursive: true });
    writeFileSync(join(here, name), JSON.stringify(value));
  }
  return here;
}

export interface Attempt {
  readonly base: string;
  readonly work: string;
  readonly env: NodeJS.ProcessEnv;
}

/** The folders of an attempt with their long names, and a project with one commit. */
export function attempt(files: Readonly<Record<string, string>>): Attempt {
  const base = folder("hx-");
  const root = join(base, `run-${"a".repeat(32)}`, `attempt-${"b".repeat(32)}`);
  const at = (name: string) => join(root, name);
  for (const name of ["work", "home", "tmp", "app_home"])
    mkdirSync(at(name), { recursive: true, mode: 0o700 });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(at("work"), name)), { recursive: true });
    writeFileSync(join(at("work"), name), text);
  }
  const git = (...words: string[]) =>
    execFileSync("git", ["-C", at("work"), "-c", "user.name=t", "-c", "user.email=t", ...words]);
  git("init", "--quiet", "-b", "main");
  git("add", ".");
  git("commit", "--quiet", "-m", "first");
  const env = {
    ...{ PATH: process.env.PATH, HOME: at("home"), TMPDIR: at("tmp"), APP_HOME: at("app_home") },
    ...{ LANG: "en_US.UTF-8", HARNESS_KERNEL_BIN: kernelBinary() },
  };
  return { base, work: at("work"), env };
}

export interface ArmSaid {
  readonly exit: number | null;
  readonly lines: readonly Record<string, unknown>[];
  readonly err: string;
  readonly account: Account | null;
}

export interface ArmCall {
  readonly here: string;
  readonly arm: string;
  readonly prompt: string;
  readonly at: Attempt;
  readonly experiment?: string;
  /** The home with which the attempt begins. */
  readonly prepared?: string;
  /** The parts on trial. */
  readonly parts?: string;
  /** Stops the arm as the Arena does it, as soon as this is true. */
  readonly stopWhen?: () => boolean;
}

export async function runArm(call: ArmCall): Promise<ArmSaid> {
  const { here, arm, prompt, at, experiment = "e1", prepared, parts, stopWhen } = call;
  const program = join(EXPERIMENTS, "arm.ts");
  const more = [
    ...(prepared === undefined ? [] : ["--prepared", prepared]),
    ...(parts === undefined ? [] : ["--parts", parts]),
  ];
  const child = spawn(process.execPath, [program, experiment, arm, "--here", here, ...more], {
    ...{ cwd: at.work, env: at.env, stdio: "pipe" as const },
  });
  let [out, err] = ["", ""];
  child.stdout.setEncoding("utf8").on("data", (piece: string) => {
    out += piece;
  });
  child.stderr.setEncoding("utf8").on("data", (piece: string) => {
    err += piece;
  });
  child.stdin.end(prompt);
  const timer =
    stopWhen === undefined
      ? undefined
      : setInterval(() => {
          if (stopWhen()) child.kill("SIGTERM");
        }, 50);
  const exit = await new Promise<number | null>((done, fail) => {
    child.once("error", fail);
    child.once("close", done);
  }).finally(() => clearInterval(timer));
  const lines = out.split("\n").filter((line) => line !== "");
  const account = err.split("\n").find((line) => line.startsWith('{"account":'));
  return {
    exit,
    lines: lines.map((line) => JSON.parse(line) as Record<string, unknown>),
    err,
    account: account === undefined ? null : (JSON.parse(account) as { account: Account }).account,
  };
}

/** What an arm has left behind: short names of homes, and kernels that serve one of them. */
export function leftBy({ base }: Attempt): readonly string[] {
  return [
    ...readdirSync(base).filter((name) => name.startsWith("h-")),
    ...kernelsOf(join(base, "h-")).map((pid) => `kernel ${pid}`),
  ];
}
