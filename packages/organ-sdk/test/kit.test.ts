/** The kit's own tests: a failing test is named, the clock can be set, and the command line starts its own kernel and prints the report. */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { systemClock } from "@harness/runtime";
import { afterAll, describe, expect, it } from "vitest";
import { type Conformance, checkPlugin, loadSource, type Report } from "../src/index.ts";
import { goodSkill } from "./support/fixtures.ts";
import { removeFolders, shortScratch } from "./support/folder.ts";
import { projectFolder } from "./support/kernel.ts";

afterAll(() => removeFolders());

const WAIT = 170_000;
const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

describe("conformance kit", () => {
  it(
    "a failing own test is named in the check, and the kit still finishes",
    async () => {
      const root = goodSkill(projectFolder(), {
        tests: [
          {
            test_id: "text-1",
            description: "Ελέγχει λέξη που λείπει",
            command: ["organ-sdk", "text-test", "text-test.json"],
          },
        ],
      });
      // The fixture of the test asks for a word that the skill does not contain.
      // Only the fixture changes: writing the folder again would put back the base manifest.
      writeFileSync(
        join(root, "text-test.json"),
        JSON.stringify({ files: ["SKILL.md"], must_contain: ["λέξη-που-λείπει"] }),
      );
      const scratch = shortScratch();
      const conformance: Conformance = await checkPlugin(loadSource(root), { scratch });
      const own = conformance.checks.find((item) => item.id === "own_tests");
      expect(own?.ok).toBe(false);
      expect(own?.detail).toBe("failing: text-1");
      expect(conformance.passed).toBe(false);
      expect(readdirSync(scratch)).toEqual([]);
    },
    WAIT,
  );

  it(
    "a test that passes without the program makes the trivial-test check fail",
    async () => {
      const root = goodSkill(projectFolder(), {
        tests: [
          {
            test_id: "node-1",
            description: "Ελέγχει χωρίς να κοιτά το πρόγραμμα",
            command: ["node", "check.mjs"],
          },
        ],
      });
      // The test exits 0 whatever the program does, so it tests nothing of the program.
      writeFileSync(join(root, "check.mjs"), "process.exit(0);\n");
      const conformance = await checkPlugin(loadSource(root), { scratch: shortScratch() });
      const trivial = conformance.checks.find((item) => item.id === "own_tests_not_trivial");
      expect(trivial?.ok).toBe(false);
      expect(trivial?.detail).toBe("the tests still pass without the program");
    },
    WAIT,
  );

  it(
    "the clock is the one that is given, so the report is the same on every run",
    async () => {
      const root = goodSkill(projectFolder());
      const scratch = shortScratch();
      // stands in: the clock of the computer, because no test can wait until a day in 2026 comes.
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
});
