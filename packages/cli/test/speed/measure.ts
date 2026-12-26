/**
 * What the harness itself costs, without the time of a model or a tool (plan §7.8). `scripts/bench_local.sh` runs it with a release kernel.
 *
 *   node packages/cli/test/speed/measure.ts KERNEL [--json]
 *
 * The answers come from a recording on this computer, so a turn is all work of the harness: its request, its commits, its counting and its checks.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { cpus, loadavg, totalmem } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { KernelClient } from "@harness/protocol";
import { parseCassette } from "@harness/testkit";
import { openScene, type Scene } from "../../src/demo/scene.ts";

/** The words of all processes of a busy computer are more than the usual megabyte, and a part of them would hide one. */
const ALL_PROCESSES = 64 * 1024 * 1024;

const BIN = fileURLToPath(new URL("../../src/bin.ts", import.meta.url));
/** How often each part is measured. */
export interface Rounds {
  readonly starts: number;
  readonly turns: number;
  readonly checks: number;
}
const WHOLE: Rounds = { starts: 15, turns: 60, checks: 400 };
/** The first turns fill the caches of the program. Afterwards comes what a person feels in a long session. */
const WARM = 5;

export interface Line {
  readonly name: string;
  readonly target: string;
  readonly p50: number;
  readonly p95: number;
  readonly unit: "ms" | "programs";
  readonly held: boolean;
}

const at = (values: readonly number[], share: number): number =>
  [...values].sort((a, b) => a - b)[
    Math.min(values.length - 1, Math.ceil(values.length * share) - 1)
  ] ?? Number.NaN;

function lineOf(name: string, values: readonly number[], most: number): Line {
  const [p50, p95] = [at(values, 0.5), at(values, 0.95)];
  return { name, target: `at most ${most} ms`, p50, p95, unit: "ms", held: p95 <= most };
}

/** Each turn reads other lines, because the harness ends a run that does the same again and again. */
function recording(count: number) {
  const usage = {
    dialect: "openai",
    prompt_tokens: 4_000,
    cached_tokens: 3_900,
    completion_tokens: 30,
  };
  const turns = Array.from({ length: count - 1 }, (_, n) => ({
    chunks: [
      { type: "tool_call", id: `r${n}`, name: "read" },
      { type: "tool_args", text: JSON.stringify({ path: "text.md", from: n * 7 + 1, lines: 7 }) },
    ],
    finish: "tool_use",
    usage,
  }));
  const last = { chunks: [{ type: "text", text: "Έτοιμο." }], finish: "stop", usage };
  return parseCassette({
    cassette_version: 1,
    name: "speed",
    model: { id: "speed-model", provider: "replay" },
    turns: [...turns, last],
  });
}

function project(scene: Scene): string {
  const folder = join(scene.world.home, "speed");
  mkdirSync(folder);
  const lines = Array.from({ length: 500 }, (_, n) => `γραμμή ${n}: one line of a text`);
  writeFileSync(join(folder, "text.md"), `${lines.join("\n")}\n`);
  writeFileSync(join(folder, "AGENTS.md"), "Γράφε σύντομα.\n");
  const git = (...words: string[]) =>
    spawnSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t", ...words]);
  git("init", "--quiet", "-b", "main");
  git("add", ".");
  git("commit", "--quiet", "-m", "first");
  return realpathSync(folder);
}

/** Milliseconds from one request to the next. `look` is called at some of them. */
export async function turns(
  kernel: string,
  look?: () => void,
  times: number[] = [],
  count = WHOLE.turns,
): Promise<number[]> {
  const scene = await openScene(kernel, recording(count), new AbortController().signal, 128_000);
  try {
    const cwd = project(scene);
    const { player } = scene.server;
    const next = player.next.bind(player);
    // watches: the replay server, and keeps the time of each request.
    player.next = (request) => {
      times.push(performance.now());
      if (times.length % 20 === 0) look?.();
      return next(request);
    };
    const said = await scene.play(["run", "Διάβασε το κείμενο.", "--check", "test -f text.md"], {
      cwd,
    });
    if (said.exit !== 0 || times.length !== count)
      throw new Error(`the run did not end as it should: ${times.length} turns, ${said.err}`);
    return times.slice(1).map((time, index) => time - (times[index] ?? time));
  } finally {
    await scene.close();
  }
}

/** Everything that this program has started, and what that has started. */
function descendants(): string[] {
  const { stdout } = spawnSync("ps", ["-axo", "pid=,ppid=,command="], {
    encoding: "utf8",
    maxBuffer: ALL_PROCESSES,
  });
  const rows = stdout.split("\n").flatMap((line) => {
    const [, pid, parent, command] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
    return command === undefined ? [] : [{ pid, parent, command }];
  });
  const ours = new Set([String(process.pid)]);
  for (let before = 0; before !== ours.size; ) {
    before = ours.size;
    for (const { pid = "", parent = "" } of rows) if (ours.has(parent)) ours.add(pid);
  }
  return rows.filter(({ pid = "" }) => ours.has(pid)).map(({ command }) => command);
}

async function permissions(system: KernelClient, root: string, checks: number): Promise<number[]> {
  const { session_id } = await system.call("ledger.session_create", {
    surface: "tui",
    mode: "ask",
    model_profile: "none",
    project_id: "speed",
    repo_root: root,
    worktree_path: null,
    git_branch: null,
  });
  const run_id = `run-${randomUUID()}`;
  await system.call("run.submit", {
    contract: {
      run_id,
      session_id,
      project: { project_id: "speed", root, display_name: "speed" },
      base_revision: null,
      contract_revision: 1,
      goal: "Measure",
      acceptance_checks: [
        { check_id: "none", kind: "command", description: "none", target: "true", required: false },
      ],
      mode: "ask",
      editable_scope: ["."],
      tool_classes: ["read", "shell", "edit"],
      privacy: { local_only: true, allowed_providers: [] },
      caps: {},
    },
  });
  const shell = (text: string) => ({
    permission: "process_exec" as const,
    tool_class: "shell" as const,
    command: { shell: text },
  });
  const asked = [
    shell("git status"),
    shell("ls -la src | head -20"),
    shell("git push origin main"),
    shell('for f in src/*.rs; do wc -l "$f"; done > lines.txt; cat lines.txt'),
    { permission: "fs_read" as const, tool_class: "read" as const, paths: [join(root, "text.md")] },
    { permission: "fs_write" as const, tool_class: "edit" as const, paths: [join(root, "νέο.md")] },
  ];
  const times: number[] = [];
  for (let n = 0; n < checks; n += 1) {
    const request = asked[n % asked.length];
    if (request === undefined) break;
    const began = performance.now();
    await system.call("trust.check_permission", { run_id, request });
    times.push(performance.now() - began);
  }
  return times;
}

/** Milliseconds until a command has given its answer and ended, with a kernel that runs already. */
async function start(words: readonly string[], env: Record<string, string>): Promise<number> {
  const began = performance.now();
  const child = spawn(process.execPath, [BIN, ...words], { env, stdio: "ignore" });
  const exit = await new Promise((done) => child.once("exit", done));
  if (exit !== 0) throw new Error(`${words.join(" ")} ended with ${exit}`);
  return performance.now() - began;
}

async function starts(scene: Scene, words: readonly string[], count: number): Promise<number[]> {
  const times: number[] = [];
  for (let n = 0; n < count; n += 1) times.push(await start(words, scene.env));
  return times;
}

export async function measure(kernel: string, rounds = WHOLE): Promise<Line[]> {
  const scene = await openScene(
    kernel,
    recording(rounds.turns),
    new AbortController().signal,
    128_000,
  );
  const lines: Line[] = [];
  try {
    lines.push(
      lineOf(
        "Start of a command that asks nobody",
        await starts(scene, ["--version"], rounds.starts),
        500,
      ),
    );
    lines.push(
      lineOf(
        "Start of a command that asks the kernel",
        await starts(scene, ["history", "--json"], rounds.starts),
        500,
      ),
    );
    lines.push(
      lineOf(
        "Permission check in the kernel",
        await permissions(scene.system, project(scene), rounds.checks),
        5,
      ),
    );
  } finally {
    await scene.close();
  }
  lines.push(
    lineOf(
      "Overhead of a turn",
      (await turns(kernel, undefined, [], rounds.turns)).slice(WARM),
      50,
    ),
  );
  const seen: string[] = [];
  await turns(kernel, () => seen.push(...descendants()), [], rounds.turns);
  if (!seen.some((command) => command.includes("harness-kernel")))
    throw new Error("the look at the programs did not see the kernel, so it proves nothing");
  const python = seen.filter((command) => /python/i.test(command)).length;
  lines.push({
    name: "Python programs in a plain session",
    target: "none",
    p50: python,
    p95: python,
    unit: "programs",
    held: python === 0,
  });
  return lines;
}

const machine = () => ({
  processor: cpus()[0]?.model ?? "unknown",
  cores: cpus().length,
  memory_gb: Math.round(totalmem() / 2 ** 30),
  system: `${process.platform} ${process.arch}`,
  node: process.version,
  load_before: Number((loadavg()[0] ?? 0).toFixed(1)),
});

if (import.meta.main) {
  const [kernel, form] = process.argv.slice(2);
  if (kernel === undefined) throw new Error("measure.ts KERNEL [--json]");
  const before = machine();
  const lines = await measure(kernel);
  const value = {
    machine: before,
    ...WHOLE,
    lines,
    held: lines.every(({ held }) => held),
  };
  if (form === "--json") console.log(JSON.stringify(value, null, 2));
  else {
    console.log(Object.values(before).join(" · "));
    for (const { name, target, p50, p95, unit, held } of lines) {
      const number = (n: number) => (unit === "ms" ? n.toFixed(1) : String(n));
      console.log(
        `${held ? "✓" : "✗"} ${name}: p50 ${number(p50)}, p95 ${number(p95)} ${unit} (${target})`,
      );
    }
  }
}
