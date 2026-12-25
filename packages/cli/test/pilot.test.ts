/**
 * `eval pilot` plays the real scenarios of the plan (§11.5): the kernel, the store, the engine and the program are the real ones.
 * stands in: the played model of the scenarios, for a real one, which would cost money.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cells } from "../src/show/look.ts";
import { ROOT } from "../src/trials/python.ts";
import { cli } from "./support/terminal.ts";

// The program names the folder without links, and on macOS the usual temporary folder is behind one.
const folder = realpathSync(mkdtempSync(join(tmpdir(), "pilot-")));

beforeAll(() => {
  // The kernels of the pilot see a computer with nothing else to do. Beside other checks they rightly let background work wait.
  const machine = join(folder, "machine");
  mkdirSync(join(machine, "proc"), { recursive: true });
  mkdirSync(join(machine, "sys/class/power_supply"), { recursive: true });
  const memory = Math.floor(totalmem() / 1024);
  writeFileSync(
    join(machine, "proc/meminfo"),
    `MemTotal: ${memory} kB\nMemAvailable: ${Math.floor(memory / 2)} kB\n`,
  );
  writeFileSync(join(machine, "proc/loadavg"), "0.00 0.05 0.01 1/500 12345\n");
  vi.stubEnv("HARNESS_SENSORS", machine);
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

const pilot = (...words: string[]) =>
  cli(["eval", "pilot", ...words], { cwd: folder, columns: 72 });

interface Played {
  readonly cases: readonly { readonly wanted: string; readonly got: string }[];
  readonly long: readonly {
    readonly answers: readonly { readonly epoch: number; readonly missing: readonly string[] }[];
  }[];
}

const LONG = { timeout: 600_000 };

describe("eval pilot", () => {
  it("shows what a change of a skill does, for a person and for a program", LONG, async () => {
    const said = await pilot("a1", "--out", "τα αποτελέσματα");
    expect([said.exit, said.err.includes("ERR_")]).toEqual([0, false]);
    // What it is doing is told while it works, and not in the result.
    expect(said.err).toContain("skills: change 1 passes");
    expect(said.err).not.toContain("pilot: ");
    const text = said.out.replace(/\s+/g, " ");
    expect(text).toMatch(
      /✓ A1 .*F1 0\.\d\d → 0\.\d\d in Greek, 0\.\d\d → 0\.\d\d in English: passes/,
    );
    expect(text).toMatch(/refused, \d+ of the protected requests get worse/);
    expect(text).toContain("tested-isolated: the models were played");
    expect(text).toContain("This says nothing about a real model.");
    const lines = said.out.split("\n");
    expect(lines).toContain(join(folder, "τα αποτελέσματα"));
    for (const line of lines.filter((one) => !one.includes(folder)))
      expect(cells(line)).toBeLessThanOrEqual(72);

    const again = await pilot("a1", "--out", "τα αποτελέσματα", "--json");
    expect(again.exit).toBe(0);
    expect(again.json()).toMatchObject({
      status: "tested-isolated",
      ok: true,
      quick: false,
      scenarios: [{ id: "a1", ok: true, changes: [{ passes: true }, { passes: false }] }],
      stories: [],
    });

    // One that did not end as it has to is a result, and the exit code of the command says so.
    const place = join(folder, "τα αποτελέσματα", "results", "a1.json");
    const kept = JSON.parse(readFileSync(place, "utf8"));
    kept.changes[0].passes = false;
    writeFileSync(place, JSON.stringify(kept));
    const wrong = await pilot("a1", "--out", "τα αποτελέσματα");
    expect([wrong.exit, wrong.out.startsWith("✗ A1")]).toEqual([1, true]);
  });

  it("shows what is refused, and that no gate has spoken without the trials", LONG, async () => {
    const said = await pilot("a4", "--quick");
    expect([said.exit, said.err.includes("ERR_")]).toEqual([0, false]);
    const text = said.out.replace(/\s+/g, " ");
    for (const line of [
      "✓ A4",
      "✓ a change that was refused gets into use by no call",
      "✓ after a change is taken back, every byte is the one of before",
      "✓ what a person has edited by hand is not written over",
      "✓ a run that belongs to a trial gets no trial of its own",
      "✓ automatic promotion cannot be switched on without a seal on Ring 0",
      "✓ a damaged file of the switches means that everything is off",
      "✓ in a fresh home nothing observes, proposes or comes into use by itself",
      "✓ A change that changes nothing staged",
      "Without the trials, so no change of E6 has a word of the gate.",
    ])
      expect(text).toContain(line);
    expect(said.out).not.toContain("✗");
    const place = said.out.trimEnd().split("\n").at(-1) ?? "";
    expect(existsSync(join(place, "results", "a4.json"))).toBe(true);
    rmSync(place, { recursive: true });
  });

  it(
    "plays short words and a conversation that is shortened, with the rules and without",
    LONG,
    async () => {
      const said = await pilot("a2", "--quick", "--json");
      expect([said.exit, said.err.includes("ERR_")]).toEqual([0, false]);
      const { out, scenarios } = said.json() as {
        out: string;
        scenarios: Record<"with_rules" | "without_rules", Played>[];
      };
      const [{ with_rules, without_rules } = expect.fail("there is no result")] = scenarios;
      const wanted = with_rules.cases.map(({ wanted }) => wanted);
      // Some of these words keep the task, and some have to be asked about.
      expect(new Set(wanted)).toEqual(new Set(["stay", "ask"]));
      expect(with_rules.cases.map(({ got }) => got)).toEqual(wanted);
      expect(without_rules.cases.map(({ got }) => got)).not.toEqual(wanted);
      const answers = with_rules.long.flatMap((long) => long.answers);
      const shortened = answers.filter(({ epoch }) => epoch > 0);
      expect(shortened.length).toBeGreaterThan(3);
      expect(shortened.flatMap(({ missing }) => missing)).toEqual([]);
      rmSync(out, { recursive: true });
    },
  );

  it("refuses an unknown name and a folder inside of the project", async () => {
    const unknown = await pilot("a3", "--json");
    expect(unknown.exit).toBe(2);
    expect(unknown.json()).toMatchObject({ error: { code: "ERR_USAGE", exit_code: 2 } });
    expect(unknown.err).toContain("There are: a1, a2, a4, e6, all");
    const inside = join(ROOT, "runs", "pilot");
    const said = await pilot("a1", "--out", inside);
    expect([said.exit, existsSync(inside)]).toEqual([2, false]);
    expect(said.err).toContain("the results cannot stand inside the project");
  });
});
