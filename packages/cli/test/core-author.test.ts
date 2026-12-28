/**
 * The harness as the author of a change of the harness (plan §10.8 steps 4 and 5): `harness_evolve.core.by_harness` gives an order to
 * `run`, in a folder that it was told. The program, the engine and the kernel are real, and the model says what a test wants.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { says, text } from "../../runtime/test/support/replay.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

const ROOT = resolve(import.meta.dirname, "../../..");

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(() => shop.close());

interface Answer {
  readonly exit: number | null;
  readonly out: string;
  readonly err: string;
}

/** As the engine starts it: the step, the folder and the order come as JSON. */
async function author(order: string, ...more: string[]): Promise<Answer> {
  const words = ["-m", "harness_evolve.core.by_harness", "--app-home", shop.at.home];
  const program = spawn(
    join(ROOT, ".venv/bin/python"),
    [...words, "--model", "replay/replay-model", ...more],
    { cwd: ROOT, env: { ...process.env, ...shop.env }, stdio: "pipe" },
  );
  let [out, err] = ["", ""];
  program.stdout.setEncoding("utf8").on("data", (piece: string) => {
    out += piece;
  });
  program.stderr.setEncoding("utf8").on("data", (piece: string) => {
    err += piece;
  });
  program.stdin.end(JSON.stringify({ step: "tests", tree: shop.root, order }));
  const exit = await new Promise<number | null>((done, fail) => {
    program.once("error", fail).once("close", done);
  });
  return { exit, out, err };
}

const used = (prompt_tokens: number, completion_tokens: number) => ({
  usage: { dialect: "openai", prompt_tokens, completion_tokens, cached_tokens: 100 },
});
const runs = async () => (await shop.at.system.call("run.list", {})).runs;

describe("the harness as an author", () => {
  it("does what the order says in the folder, and says what it has used", async () => {
    const server = await shop.scene([
      { ...writes("test/μερίδιο.test.ts", "// νέο\n"), ...used(1000, 20) },
      { ...says(text("Έγινε.")), ...used(1100, 5) },
    ]);
    const said = await author("Γράψε ένα τεστ στο test/μερίδιο.test.ts.");
    expect(said).toMatchObject({ exit: 0, err: "" });
    expect(JSON.parse(said.out)).toEqual({ text: "Έγινε.", tokens: 2125, cost_usd: 0 });
    expect(readFileSync(shop.inProject("test/μερίδιο.test.ts"), "utf8")).toBe("// νέο\n");
    expect(JSON.stringify(server.player.requests[0]?.request)).toContain("Γράψε ένα τεστ");
    // It is a trial, and nobody learns from it.
    const wish = { origin_id: "evolve_trial" } as const;
    const { runs: trials } = await shop.at.system.call("run.list", wish);
    expect(trials.map(({ state }) => state)).toEqual(["succeeded"]);
    expect(await runs()).toHaveLength(1);
  });

  it("starts no tests of the project at the end, because new ones have to fail", async () => {
    const server = await shop.scene([writes("α.test.ts", "// red\n"), says(text("Έγινε."))]);
    const scripts = { test: "touch ran.txt; false" };
    writeFileSync(shop.inProject("package.json"), JSON.stringify({ scripts }));
    expect(await author("Γράψε ένα τεστ που αποτυγχάνει.")).toMatchObject({ exit: 0 });
    expect(existsSync(shop.inProject("ran.txt"))).toBe(false);
    expect(server.player.requests).toHaveLength(2);
    // Nothing was even looked for: a command that is not there would give the same folder.
    const [run] = await runs();
    const { events } = await shop.at.system.call("run.events", { run_id: run?.run_id ?? "" });
    const checks = events.map(({ payload }) => payload).filter(({ phase }) => phase === "check");
    expect(checks.map(({ check_id }) => check_id)).toEqual(["person"]);
  });

  it("refuses what would need the word of a person, and does not wait for one", async () => {
    await shop.scene([
      writes("../beside.txt", "έξω\n"),
      bash("curl -s https://example.com", "c2"),
      says(text("Δεν μπόρεσα.")),
    ]);
    const said = await author("Γράψε έξω από τον φάκελο.");
    expect(said.exit).toBe(0);
    expect(JSON.parse(said.out)).toMatchObject({ text: "Δεν μπόρεσα." });
    expect(existsSync(join(shop.root, "../beside.txt"))).toBe(false);
    const { questions } = await shop.at.owner.call("trust.approval_list", {});
    expect(questions).toEqual([]);
  });

  it("never invents a number that nobody knows", async () => {
    await shop.scene([says(text("Τίποτα."))]);
    const said = await author("Μην αλλάξεις τίποτα.");
    expect(JSON.parse(said.out)).toMatchObject({ tokens: null });
  });

  it("says why when there is no run at all", async () => {
    await shop.scene([says(text("nobody asks"))]);
    const before = (await runs()).length;
    const said = await author("Κάνε κάτι.", "--max-tokens", "-1");
    expect({ exit: said.exit, out: said.out }).toEqual({ exit: 1, out: "" });
    expect(said.err).toMatch(/max-tokens/u);
    expect((await runs()).length).toBe(before);
  });
});
