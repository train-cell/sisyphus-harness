/**
 * How fast the interface is there and how fast it answers a key (plan §7.8), in a real terminal of 80 columns with the picture.
 * `scripts/bench_local.sh --tui` runs it with a release kernel.
 *
 *   node packages/cli/test/speed/tui.ts KERNEL
 *
 * The clock begins when the program is started and when a key is written, and stops when the terminal has got the picture that shows it. So
 * the way through the pseudo terminal and back is in every number.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { join } from "node:path";
import { parseCassette } from "@harness/testkit";
import { openScene, type Scene } from "../../src/demo/scene.ts";
import { pause, Terminal } from "../tui/support/pty.ts";

const STARTS = 20;
const TASKS = 10;
const LETTERS = 12;
const LATE_MS = 20_000;
const usage = { dialect: "openai", prompt_tokens: 400, cached_tokens: 0, completion_tokens: 30 };

/** A question, then an answer that streams longer than anybody looks. */
const task = (n: number) => [
  {
    chunks: [
      { type: "tool_call", id: `c${n}`, name: "bash" },
      { type: "tool_args", text: JSON.stringify({ command: `touch x${n}` }) },
    ],
    finish: "tool_use",
    usage,
  },
  {
    chunks: Array.from({ length: 400 }, (_, at) => ({
      type: "text",
      text: at % 12 === 11 ? "γραμμή.\n\n" : "λόγια και words ",
      delay_ms: 25,
    })),
    finish: "stop",
    usage,
  },
];
const cassette = parseCassette({
  cassette_version: 1,
  name: "speed-tui",
  model: { id: "speed-model", provider: "replay" },
  turns: Array.from({ length: TASKS }, (_, n) => task(n)).flat(),
});

function project(scene: Scene): string {
  const folder = join(scene.world.home, "speed");
  mkdirSync(folder);
  writeFileSync(join(folder, "AGENTS.md"), "Γράφε σύντομα.\n");
  const git = (...words: string[]) =>
    spawnSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t", ...words]);
  git("init", "--quiet", "-b", "main");
  git("add", ".");
  git("commit", "--quiet", "-m", "first");
  return realpathSync(folder);
}

/** Milliseconds from `from` until the screen shows it. */
async function until(at: Terminal, isThere: (text: string) => boolean, from: number) {
  while (!isThere(at.text)) {
    if (performance.now() - from > LATE_MS)
      throw new Error(`it never came. The screen:\n${at.text}`);
    await pause(1);
  }
  return performance.now() - from;
}

const times = new Map<string, { readonly most: number; readonly all: number[] }>();
const note = (name: string, most: number, ms: number) => {
  const all = times.get(name)?.all ?? [];
  all.push(ms);
  times.set(name, { most, all });
};
const has = (words: string) => (text: string) => text.includes(words);
const isDrawn = has("Enter sends");

async function starts(shop: { root: string; env: Record<string, string> }): Promise<void> {
  for (let n = 0; n < STARTS; n += 1) {
    const at = new Terminal(shop);
    const from = await at.begun;
    note("Terminal ready for input", 500, await until(at, isDrawn, from));
    const typed = performance.now();
    at.type("ω");
    note("The first key", 200, await until(at, has("ω\n"), typed));
    note("The first screen with all answers", 500, await until(at, has("last     "), from));
    await at.close();
  }
}

async function answers(shop: { root: string; env: Record<string, string> }): Promise<void> {
  const at = new Terminal(shop, { rows: 40 });
  await until(at, has("last     "), performance.now());
  const press = async (name: string, key: string, isThere: (text: string) => boolean) => {
    const from = performance.now();
    at.type(key);
    note(name, 200, await until(at, isThere, from));
  };
  const line = () => at.text.split("\n").at(-3) ?? "";
  const letters = async (name: string) => {
    for (let n = 0; n < LETTERS; n += 1) {
      const before = line();
      await press(name, "λ", () => line().length > before.length || line() !== before);
      await pause(40);
    }
    at.type("\u0015");
    await until(at, () => line() === "", performance.now());
  };
  for (let n = 0; n < TASKS; n += 1) {
    await letters("A letter in the line");
    const goal = `Φτιάξε το αρχείο ${n}`;
    at.type(goal);
    await until(at, has(goal), performance.now());
    await press("Enter: the task is taken", "\r", has("Esc stops it"));
    await until(at, has("look closer"), performance.now());
    // A question takes no key before it could be read.
    await pause(1_000);
    await press("y at a question", "y", (text) => !text.includes("look closer"));
    await until(at, has("λόγια"), performance.now());
    await letters("A letter while an answer streams");
    await press("Esc: it stops", "\u001b", (text) => !text.includes("Esc stops it"));
    await until(at, (text) => !text.includes("stopping"), performance.now());
    at.type("/new", "\r");
    await until(at, (text) => !text.includes("❯ "), performance.now());
  }
  await at.close();
}

const [kernel] = process.argv.slice(2);
if (kernel === undefined) throw new Error("tui.ts KERNEL");
const load = () => (loadavg()[0] ?? 0).toFixed(1);
const before = load();
const scene = await openScene(kernel, cassette, new AbortController().signal, 128_000);
try {
  const { NO_COLOR: _, ...env } = scene.env;
  // Whoever is measured finds the kernel that runs. This name makes sure that nobody starts another one.
  const shop = { root: project(scene), env: { ...env, HARNESS_KERNEL_BIN: "/usr/bin/true" } };
  await starts(shop);
  await answers(shop);
} finally {
  await scene.close();
}
console.log(`load ${before} before, ${load()} after`);
for (const [name, { most, all }] of times) {
  const sorted = all.toSorted((a, b) => a - b);
  const part = (share: number) => sorted[Math.ceil(sorted.length * share) - 1] ?? Number.NaN;
  const [p50, p95] = [part(0.5), part(0.95)];
  console.log(
    `${p95 <= most ? "✓" : "✗"} ${name}: p50 ${p50.toFixed(0)}, p95 ${p95.toFixed(0)} ms (at most ${most} ms, ${all.length} times)`,
  );
}
