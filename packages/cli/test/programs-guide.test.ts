/**
 * The two programs of `docs/guides/PROGRAMS.md`: each one gives the harness a task, follows it, lets its person answer, reads the receipt and
 * stops a run. They run here as a person would start them, against the real program, address and kernel. stands in: the replay server, for a
 * real model, which would cost money, and the test for the person at the terminal.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { runsIn } from "./support/team.ts";
import { bash, Workshop } from "./support/workshop.ts";

/** So the types of the program are checked with those of the tests. */
export type First = typeof import("../../../docs/guides/programs/first.ts");

const ROOT = resolve(import.meta.dirname, "../../..");
const GUIDE = join(ROOT, "docs/guides");
const PROGRAMS = [
  ["TypeScript", process.execPath, "first.ts"],
  ["Python", join(ROOT, ".venv/bin/python"), "first.py"],
] as const;

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

/** Starts one of them in a terminal of its own, and lets the test read and type there. */
function started(command: string, file: string, goal: string) {
  const child = spawn(command, [join(GUIDE, "programs", file), shop.root, goal], {
    env: {
      ...shop.env,
      PATH: process.env.PATH ?? "",
      PYTHONUNBUFFERED: "1",
      PYTHONPATH: join(ROOT, "python"),
    },
    cwd: shop.at.home,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let said = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (bytes: Buffer) => {
      said += bytes.toString("utf8");
    });
  const ended = new Promise<number | null>((done) => child.once("close", done));
  /** Waits for these words, and not for a program that has ended without them. */
  const shows = async (words: string | RegExp) => {
    let isOver = false;
    void ended.then(() => {
      isOver = true;
    });
    await vi.waitUntil(() => isOver || new RegExp(words, "u").test(said), { timeout: 40_000 });
    expect(said).toMatch(words);
  };
  return {
    child,
    ended,
    shows,
    said: () => said,
    types: (line: string) => child.stdin.write(`${line}\n`),
  };
}
const newest = async () => (await runsIn(shop)).at(-1);

describe.each(PROGRAMS)("the program in %s", (_language, command, file) => {
  it("begins a task, shows it, asks its person what the run asks, and reads the receipt", async () => {
    await shop.scene([bash("touch yes.txt"), says(text("Έγινε, το άγγιξα."))]);
    const at = started(command, file, "Άγγιξε το yes.txt");
    await at.shows(/touch yes\.txt[\s\S]*yes or no/u);
    expect(existsSync(shop.inProject("yes.txt"))).toBe(false);
    at.types("yes");
    expect(await at.ended, at.said()).toBe(0);
    expect(existsSync(shop.inProject("yes.txt"))).toBe(true);
    expect(at.said()).toContain("Έγινε, το άγγιξα.");
    expect(at.said()).toMatch(/succeeded/u);
    expect(await newest()).toMatchObject({ goal: "Άγγιξε το yes.txt", state: "succeeded" });
  });

  it("does nothing that its person has not allowed", async () => {
    await shop.scene([bash("touch no.txt"), says(text("Τότε όχι."))]);
    const at = started(command, file, "Άγγιξε το no.txt");
    await at.shows("yes or no");
    // Only the one word is a yes.
    at.types("y");
    expect(await at.ended, at.said()).toBe(0);
    expect(existsSync(shop.inProject("no.txt"))).toBe(false);
    expect(at.said()).toContain("Τότε όχι.");
  });

  it("takes no answer from a terminal at which nobody is", async () => {
    await shop.scene([bash("touch nobody.txt"), says(text("Κανείς εδώ."))]);
    const at = started(command, file, "Άγγιξε το nobody.txt");
    at.child.stdin.end();
    expect(await at.ended, at.said()).toBe(0);
    expect(existsSync(shop.inProject("nobody.txt"))).toBe(false);
  });

  it("stops the run while it asks, and takes that for no answer", async () => {
    await shop.scene([bash("touch late.txt"), says(text("Ποτέ."))]);
    const at = started(command, file, "Άγγιξε το late.txt");
    await at.shows("yes or no");
    at.child.kill("SIGINT");
    expect(await at.ended, at.said()).toBe(1);
    expect(existsSync(shop.inProject("late.txt"))).toBe(false);
    expect(await newest()).toMatchObject({ goal: "Άγγιξε το late.txt", state: "cancelled" });
  });

  it("lets no words of a model move its terminal", async () => {
    await shop.scene([says(text("Πριν\u001b[2Jμετά\u202e."))]);
    const at = started(command, file, "Γράψε κάτι");
    expect(await at.ended, at.said()).toBe(0);
    expect(at.said()).toContain("Πριν");
    expect(at.said()).toContain("μετά");
    for (const sign of ["\u001b", "\u202e"]) expect(at.said()).not.toContain(sign);
  });

  it("stops the run with Ctrl-C, and leaves nothing at work behind", async () => {
    await shop.scene([says(text("Αρχίζω."), text(" Ποτέ.", 1))], {
      sleep: () => new Promise<void>(() => undefined),
    });
    const at = started(command, file, "Κάτι μεγάλο");
    await at.shows("Αρχίζω.");
    at.child.kill("SIGINT");
    expect(await at.ended, at.said()).toBe(1);
    expect(at.said()).toContain("cancelled");
    expect(await newest()).toMatchObject({ goal: "Κάτι μεγάλο", state: "cancelled" });
  });
});

describe("the guide", () => {
  const guide = () => readFileSync(join(GUIDE, "PROGRAMS.md"), "utf8");

  it.each([
    ["ts", "first.ts"],
    ["python", "first.py"],
  ])("shows only %s that stands in %s", (language, file) => {
    const program = readFileSync(join(GUIDE, "programs", file), "utf8");
    const shown = [
      ...guide().matchAll(new RegExp(`^\`\`\`${language}\\n([\\s\\S]*?)^\`\`\`$`, "gmu")),
    ];
    expect(shown.length).toBeGreaterThan(0);
    for (const [, body = ""] of shown) expect(program).toContain(body);
  });
});
