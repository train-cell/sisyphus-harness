/** The kit as the kernel starts it: one question, one answer, and nothing that it leaves running. */
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { kernelBinary, kernelsOf } from "../../protocol/test/client/support/real-kernel.ts";
import type { Report } from "../src/index.ts";
import { goodSkill } from "./support/fixtures.ts";
import { removeFolders, shortScratch } from "./support/folder.ts";
import { projectFolder } from "./support/kernel.ts";

const JUDGE = fileURLToPath(new URL("../src/judge.ts", import.meta.url));
const MINUTES = 600_000;

const children: ChildProcess[] = [];
afterAll(async () => {
  for (const child of children) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    child.kill("SIGTERM");
    await once(child, "exit");
  }
  removeFolders();
});

const question = (folder: string, scratch: string, limitMs = MINUTES) =>
  JSON.stringify({ folder, scratch, kernel: kernelBinary(), limit_ms: limitMs });

/** Asks the kit as the kernel does: nothing but the question tells it anything. */
function ask(asked: string) {
  const child = spawn(process.execPath, [JUDGE], { env: { PATH: "/usr/bin:/bin" } });
  children.push(child);
  child.stdin.end(asked);
  const end = once(child, "exit").then(([code]) => code as number | null);
  return { child, said: text(child.stdout), why: text(child.stderr), end };
}

/** The home of the kernel that the kit has started, once that answers. */
async function homeIn(scratch: string): Promise<string> {
  return expect
    .poll(() => {
      const [work] = readdirSync(scratch);
      const home = join(scratch, work ?? "", "h");
      return existsSync(join(home, "run", "kernel.sock")) ? home : "";
    })
    .not.toBe("")
    .then(() => join(scratch, readdirSync(scratch)[0] ?? "", "h"));
}

/** The one thing that the kit says when it has no answer: why. */
async function reasonOf(said: Promise<string>): Promise<string> {
  const { error, detail, ...more } = JSON.parse(await said) as Record<string, unknown>;
  expect(error).toBe("ERR_KIT_SILENT");
  expect(more).toEqual({});
  return String(detail);
}

const allGone = (home: string) => expect.poll(() => kernelsOf(home)).toEqual([]);

describe("the kit as the kernel starts it", () => {
  it("answers with every check and with the counts of the refusals, and leaves nothing", async () => {
    const scratch = shortScratch();
    const { said, why, end } = ask(question(goodSkill(projectFolder()), scratch));
    const report = JSON.parse(await said) as Report;
    expect(await why).toBe("");
    expect(await end).toBe(0);
    expect(report).toMatchObject({
      organ_id: "good-skill",
      passed: true,
      negative_total: 10,
      negative_refused: 10,
    });
    expect(report.checks).toHaveLength(17);
    expect(report.checks.filter((check) => !check.ok)).toEqual([]);
    expect(readdirSync(scratch)).toEqual([]);
  });

  it("an answer about a bad folder is an answer too", async () => {
    const folder = projectFolder();
    writeFileSync(join(folder, "organ.json"), "{");
    const { said, end } = ask(question(folder, shortScratch()));
    const report = JSON.parse(await said) as Report;
    expect(await end).toBe(0);
    expect(report.passed).toBe(false);
    expect(report.checks.map((check) => [check.id, check.code])).toEqual([
      ["manifest", "ERR_MANIFEST"],
    ]);
  });

  it("without a question that it can read it says that there is no answer, and why", async () => {
    const { said, why, end } = ask("ερώτηση");
    expect(await reasonOf(said)).toContain("JSON");
    expect(await why).toContain("ends without an answer");
    expect(await end).toBe(0);
  });

  it("says why its kernel does not start, with the code of the error", async () => {
    const asked = {
      folder: goodSkill(projectFolder()),
      scratch: shortScratch(),
      limit_ms: MINUTES,
    };
    const { said, end } = ask(JSON.stringify({ ...asked, kernel: "/dev/null/no-kernel" }));
    const why = await reasonOf(said);
    expect(why).toContain("does not exist");
    expect(why).toContain("(ERR_KERNEL_BINARY)");
    expect(await end).toBe(0);
  });

  it("its time and a signal end it, and its kernel ends before it", async () => {
    for (const how of ["time", "signal"]) {
      const scratch = shortScratch();
      const asked = question(goodSkill(projectFolder()), scratch, how === "time" ? 1 : MINUTES);
      const { child, said, why, end } = ask(asked);
      if (how === "signal") {
        await homeIn(scratch);
        child.kill("SIGTERM");
      }
      const reason = how === "time" ? "its time is over" : "it was told to";
      expect(await reasonOf(said), how).toBe(reason);
      expect(await why).toContain(reason);
      expect(await end, how).toBe(0);
      expect(kernelsOf(scratch), how).toEqual([]);
    }
  });

  it("ends by itself when the kernel that has asked is gone", async () => {
    const scratch = shortScratch();
    const asked = question(goodSkill(projectFolder()), scratch);
    // It plays the kernel that asks: it starts the kit, and then something kills it.
    const asker = spawn(
      process.execPath,
      [
        "-e",
        `const kit = require("node:child_process").spawn(process.execPath, [process.argv[1]], { stdio: ["pipe", "ignore", "ignore"], detached: true });
         kit.stdin.end(process.argv[2]); console.log(kit.pid); setInterval(() => {}, 1000);`,
        JUDGE,
        asked,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    children.push(asker);
    const [line] = (await once(asker.stdout, "data")) as [Buffer];
    const kit = Number(line.toString());
    expect(kit).toBeGreaterThan(1);
    const home = await homeIn(scratch);
    asker.kill("SIGKILL");
    await once(asker, "exit");
    await expect.poll(() => isAlive(kit)).toBe(false);
    await allGone(home);
  });
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // intentionally ignored: a process that is not there is what this asks about
    return false;
  }
}
