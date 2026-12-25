/** The kit's own tests: a failing test is named, the clock can be set, and the command line starts its own kernel and prints the report. */
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { systemClock } from "@harness/runtime";
import { afterAll, describe, expect, it } from "vitest";
import { kernelsOf } from "../../protocol/test/client/support/real-kernel.ts";
import { checkPlugin, loadSource, type Report } from "../src/index.ts";
import { goodSkill } from "./support/fixtures.ts";
import { removeFolders, shortScratch } from "./support/folder.ts";
import { projectFolder } from "./support/kernel.ts";
import { check, failing, kit, KIT_WAIT as WAIT } from "./support/kit.ts";

afterAll(() => removeFolders());

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

describe("conformance kit", () => {
  /** A text test with this fixture, beside the good one. */
  const withTextTest = (fixture: object) =>
    goodSkill(
      projectFolder(),
      {
        tests: ["text-test.json", "second.json"].map((name, index) => ({
          test_id: `text-${index + 1}`,
          description: "Ελέγχει τα λόγια της οδηγίας",
          command: ["organ-sdk", "text-test", name],
        })),
      },
      { "second.json": JSON.stringify(fixture) },
    );
  const programTest = (test_id: string, file: string) => ({
    test_id,
    description: "Ελέγχει το πρόγραμμα",
    command: ["node", file],
  });

  it(
    "an own test that misses a word, or finds one that must not be there, is named, and the kit still finishes",
    async () => {
      for (const fixture of [
        { files: ["SKILL.md"], must_contain: ["λέξη-που-λείπει"], must_not_contain: [] },
        { files: ["SKILL.md"], must_contain: ["Οδηγία"], must_not_contain: ["σύντομα"] },
      ]) {
        const conformance = await kit(withTextTest(fixture));
        expect(failing(conformance)).toBe("own_tests|null|failing: text-2");
      }
    },
    WAIT,
  );

  it(
    "a text test that asks for nothing is trivial, although the other one is good",
    async () => {
      const nothing = { files: ["SKILL.md"], must_contain: [], must_not_contain: ["ΠΡΟΣΩΡΙΝΟ"] };
      const trivial = check(await kit(withTextTest(nothing)), "own_tests_not_trivial");
      expect(trivial.ok).toBe(false);
      expect(trivial.detail).toMatch(/: text-2$/u);
    },
    WAIT,
  );

  it(
    "each test has to notice an empty program: one good test does not excuse the others",
    async () => {
      const files = {
        "good.mjs": `import { run } from "./entry.mjs";
if ((await run({ text: "Γεια" })).letters !== 4) process.exit(1);
`,
        // It ends with 0 whatever the program does, so it tests nothing of it.
        "idle.mjs": 'import * as entry from "./entry.mjs";\nconsole.log(typeof entry);\n',
      };
      const permissions = [{ permission: "process_exec", scopes: ["."] }];
      const good = [programTest("good", "good.mjs")];
      expect(
        failing(await kit(goodSkill(projectFolder(), { permissions, tests: good }, files))),
      ).toBe("");
      const tests = [...good, programTest("idle", "idle.mjs")];
      const conformance = await kit(goodSkill(projectFolder(), { permissions, tests }, files));
      expect(check(conformance, "own_tests").ok).toBe(true);
      const trivial = check(conformance, "own_tests_not_trivial");
      expect(trivial.ok).toBe(false);
      expect(trivial.detail).toMatch(/: idle$/u);
    },
    WAIT,
  );

  it(
    "a test whose program no scope names is not started",
    async () => {
      const tests = [programTest("other", "other.mjs")];
      const files = { "other.mjs": "process.exit(0);\n" };
      const conformance = await kit(goodSkill(projectFolder(), { tests }, files));
      expect(check(conformance, "own_tests").code).toBe("ERR_RIGHT_NOT_DECLARED");
    },
    WAIT,
  );

  it(
    "the clock is the one that is given, so the report is the same on every run",
    async () => {
      const root = goodSkill(projectFolder());
      const scratch = shortScratch();
      // stands in: the clock of the computer, because a fixed moment has to come back in the report
      const clock = { ...systemClock, now: () => Date.UTC(2026, 11, 24, 12, 0, 0) };
      const conformance = await checkPlugin(loadSource(root), { scratch, clock });
      expect(conformance.checked_utc).toBe("2026-12-24T12:00:00.000Z");
    },
    WAIT,
  );

  it(
    "the command line checks a folder with a kernel of its own and prints the report",
    () => {
      const root = goodSkill(projectFolder());
      const out = join(projectFolder(), "report.json");
      const run = spawnSync(process.execPath, [CLI, "check", root, "--out", out], {
        encoding: "utf8",
        timeout: WAIT,
      });
      expect(run.stderr).toBe("");
      expect(run.status).toBe(0);
      const report = JSON.parse(readFileSync(out, "utf8")) as {
        passed: boolean;
        negative_total: number;
        negative_refused: number;
      };
      expect(report.passed).toBe(true);
      expect(report.negative_total).toBe(10);
      expect(report.negative_refused).toBe(10);
      expect(JSON.parse(run.stdout)).toEqual(JSON.parse(readFileSync(out, "utf8")));
    },
    WAIT,
  );

  it("the command line takes no application home: it says usage and exits 2 without a folder", () => {
    const run = spawnSync(process.execPath, [CLI, "check"], { encoding: "utf8", timeout: 60_000 });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("usage: organ-sdk check <folder>");
    expect(run.stderr).not.toContain("APP_HOME");
  });

  it("a folder that nobody can read as a plugin has the one check that says why, and exits 1", () => {
    const root = projectFolder();
    writeFileSync(join(root, "SKILL.md"), "# Οδηγία\n");
    const run = spawnSync(process.execPath, [CLI, "check", root], {
      encoding: "utf8",
      timeout: 60_000,
    });
    expect(run.status).toBe(1);
    const report = JSON.parse(run.stdout) as Report;
    expect(report.passed).toBe(false);
    expect(report.checks).toHaveLength(1);
    expect(report.checks[0]).toMatchObject({ id: "manifest", ok: false, code: "ERR_MANIFEST" });
  });

  it("a folder that is not there exits 2 and makes nothing", () => {
    const missing = join(projectFolder(), "missing");
    const run = spawnSync(process.execPath, [CLI, "check", missing], {
      encoding: "utf8",
      timeout: 60_000,
    });
    expect(run.status).toBe(2);
    expect(existsSync(missing)).toBe(false);
  });

  it("an option that nobody reads, one without its value and a second folder are refused with the usage", () => {
    const root = goodSkill(projectFolder());
    for (const more of [["--outt", "x"], ["--out"], [root]]) {
      const run = spawnSync(process.execPath, [CLI, "check", root, ...more], {
        encoding: "utf8",
        timeout: 60_000,
      });
      expect([run.status, run.stdout], more[0]).toEqual([2, ""]);
      expect(run.stderr).toContain("usage: organ-sdk check <folder>");
    }
  });

  it(
    "a signal ends the command with its kernel, and nothing of it stays",
    async () => {
      for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"] as const) {
        const temporary = shortScratch();
        const child = spawn(process.execPath, [CLI, "check", goodSkill(projectFolder())], {
          env: { ...process.env, TMPDIR: temporary },
          stdio: "ignore",
        });
        const ended = once(child, "exit");
        const socket = () =>
          readdirSync(temporary, { recursive: true }).some((name) =>
            /kernel\.sock$/u.test(`${name}`),
          );
        await expect.poll(socket, { timeout: 60_000 }).toBe(true);
        expect(kernelsOf(temporary)).toHaveLength(1);
        child.kill(signal);
        expect(await ended, signal).toEqual([128 + constants.signals[signal], null]);
        expect(kernelsOf(temporary), signal).toEqual([]);
        expect(readdirSync(temporary), signal).toEqual([]);
      }
    },
    WAIT,
  );
});
