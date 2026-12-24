/**
 * A home with earlier work (plan §11.6 E3): real runs of the program make it, and every attempt begins with a copy of its own. The programs,
 * the kernels and the homes are real. stands in: the played models, for real ones, which would cost money.
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { args, call, calls, says, text } from "../../../runtime/test/support/replay.ts";
import { attempt, experiments, folder, leftBy, removeFolders, runArm } from "./support.ts";

afterEach(removeFolders);

const PROGRAM = resolve(
  fileURLToPath(import.meta.url),
  "../../../../../evals/experiments/prepare.ts",
);
const at = (when: object, turn: object) => ({ ...turn, when });
const PROMPT = "Ποιο είναι το όριο στο limit.txt;";
const reads = [
  at({ turn: 1 }, calls(call("c1", "read"), args({ path: "limit.txt" }))),
  at({ contains: "limit = 7" }, says(text("Είναι 7."))),
];
const PATTERN = {
  ...{ name: "question", times: 2, model: "small", goal: "What is the limit in limit-{n}.txt?" },
  files: { "limit-{n}.txt": "limit = {n}\n" },
  checks: ["test -f limit-{n}.txt"],
  turns: [
    at({ turn: 1 }, calls(call("c1", "read"), args({ path: "limit-{n}.txt" }))),
    at({ contains: "limit = {n}" }, says(text("It is {n}."))),
  ],
};

function own(patterns: unknown): string {
  const here = experiments({
    prompt: PROMPT,
    turns: { small: reads, large: reads },
    arms: { named: { options: ["--model", "large/large"] }, chosen: {} },
    played: { default: "large", routing: ["small", "large"] },
    task: { checks: ["test -f limit.txt"] },
  });
  writeFileSync(join(here, "e1", "warm-up.json"), JSON.stringify(patterns));
  return here;
}

async function prepare(here: string, to: string, ...more: string[]) {
  const { env, base } = attempt({ "README.md": "x\n" });
  const words = [PROGRAM, "e1", to, "--here", here, "--base", base, ...more];
  const child = spawn(process.execPath, words, { env, stdio: "pipe" });
  let [out, err] = ["", ""];
  child.stdout.setEncoding("utf8").on("data", (piece: string) => {
    out += piece;
  });
  child.stderr.setEncoding("utf8").on("data", (piece: string) => {
    err += piece;
  });
  const exit = await new Promise<number | null>((done) => child.once("close", done));
  return { exit, out, err, left: leftBy({ base, work: "", env }) };
}

describe("a home with earlier work", () => {
  it("is made by real runs, and each attempt has a copy of its own and counts only itself", async () => {
    const here = own({ format: "warm_up/1", patterns: [PATTERN] });
    const to = folder("warm-");
    const made = await prepare(here, to);
    expect([made.exit, made.err, made.left]).toEqual([0, "", []]);
    const { warm_up } = JSON.parse(made.out);
    expect(warm_up).toMatchObject({ runs: 2, finished: 2, models: { small: { requests: 4 } } });
    expect(warm_up.elapsed_ms).toBeGreaterThan(0);
    // The projects of the earlier work are gone. Only what the program has written down about them stays.
    expect(readdirSync(join(to, "work"))).toEqual([]);

    const home = join(to, "home");
    for (const _time of [1, 2]) {
      const place = attempt({ "limit.txt": "limit = 7\n" });
      const done = await runArm({ here, arm: "chosen", prompt: PROMPT, at: place, prepared: home });
      expect(done.exit).toBe(0);
      // The two runs from before are no helpers of this one, and the second attempt does not see the first.
      expect(done.account).toMatchObject({ helpers: 0, turns: 2, tools: [{ tool: "read" }] });
      // Two finished tasks prove nothing yet, so the usual model does it, although the small one is there.
      expect(done.account?.models).toMatchObject({ large: { requests: 2 } });
      expect(done.account?.route?.basis).toContain("no model has proven yet");
      expect(leftBy(place)).toEqual([]);
    }
  }, 120_000);

  it.each([
    ["ERR_SETTINGS_INVALID", { format: "warm_up/0", patterns: [] }],
    ["ERR_SETTINGS_INVALID", { format: "warm_up/1", patterns: [{ ...PATTERN, times: 0 }] }],
    [
      "ERR_RECORDING_GAP",
      {
        format: "warm_up/1",
        patterns: [{ ...PATTERN, turns: [at({ contains: "?" }, says(text("x")))] }],
      },
    ],
  ])(
    "is refused with %s and leaves no program behind",
    async (code, patterns) => {
      const to = folder("warm-");
      const made = await prepare(own(patterns), to);
      expect([made.exit, made.out, made.left]).toEqual([1, "", []]);
      expect(made.err).toContain(`prepare: ${code}`);
      expect(existsSync(join(to, "home", "run", "kernel.sock"))).toBe(false);
    },
    60_000,
  );
});
