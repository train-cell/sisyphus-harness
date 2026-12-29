/** Arguments, exit codes, widths and the one result: what can be said without a task (plan H12). */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRAND, KernelError } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { killKernel, removeHomes } from "../../protocol/test/client/support/real-kernel.ts";
import { kernelHome, submit } from "../../runtime/test/support/kernel-run.ts";
import { commandIn, readArguments } from "../src/arguments.ts";
import { COMMANDS } from "../src/commands.ts";
import { EXIT, EXIT_MEANING, exitOfError, exitOfRun } from "../src/exit.ts";
import { find } from "../src/find.ts";
import { findRun } from "../src/runs.ts";
import { cells, duration, fit, table, wrapped } from "../src/show/look.ts";
import { cli } from "./support/terminal.ts";

const shape = {
  name: "do",
  places: ["RUN", "MORE?"],
  options: { after: { type: "string" } },
} as const;

describe("arguments", () => {
  it("are read, with a dash for the standard input and Greek words", () => {
    const given = readArguments(shape, ["-", "ναι", "--after", "3", "--jsonl"]);
    expect([given.places, given.options.after, given.form]).toEqual([["-", "ναι"], "3", "jsonl"]);
    expect(readArguments(shape, ["a", "--", "--after"]).places).toEqual(["a", "--after"]);
  });

  it.each([
    [[], "do needs RUN"],
    [["a", "b", "c"], 'do does not take "c"'],
    [["a", "--unknown"], "Unknown option '--unknown'"],
    [["a", "--after"], "--after"],
    [["a", "--json", "--jsonl"], "not both"],
    [["a", "--json=yes"], "--json"],
  ])("%j are refused, and the message says why", (words, why) => {
    expect(() => readArguments(shape, words)).toThrow(why);
  });

  it("find the longer name first", () => {
    const [one, two] = [
      { ...shape, name: "eval" },
      { ...shape, name: "eval compare" },
    ];
    expect(commandIn(["eval", "compare", "a"], [one, two])).toEqual({ command: two, rest: ["a"] });
    expect(commandIn(["eval", "other"], [one, two])).toEqual({ command: one, rest: ["other"] });
    expect(commandIn(["other"], [one, two])).toBeNull();
  });
});

describe("exit codes", () => {
  it("are the published ones", () => {
    expect(Object.keys(EXIT_MEANING).map(Number)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 130]);
    expect(Object.values(EXIT).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 130]);
  });

  it.each([
    ["succeeded", null, 0],
    ["succeeded", "answer_missing", 3],
    ["failed", "check_failed", 1],
    ["failed", "repeated_failure", 1],
    ["failed", "provider_unreachable", 6],
    ["failed", "provider_not_allowed", 4],
    ["failed", "effect_unknown", 7],
    ["cancelled", "user_cancelled", 130],
    ["budget_exhausted", "turn_limit", 5],
    ["waiting_approval", null, 3],
    ["waiting_input", null, 3],
    ["reconciling", "worker_lost", 7],
    ["running", null, 0],
  ])("%s (%s) is %i", (state, state_reason, exit) => {
    expect(exitOfRun({ state, state_reason })).toBe(exit);
  });

  it.each([
    ["ERR_SCHEMA_TYPE", 2],
    ["ERR_MCP_SETTINGS", 2],
    ["ERR_NOT_FOUND", 2],
    ["ERR_SCHEMA_TOO_NEW", 6],
    ["ERR_APPROVAL_REQUIRED", 3],
    ["ERR_DENIED", 4],
    ["ERR_PATH_OUTSIDE", 4],
    ["ERR_PAUSED", 4],
    ["ERR_BUDGET_EXHAUSTED", 5],
    ["ERR_KERNEL_NOT_RUNNING", 6],
    ["ERR_LEDGER_CORRUPT", 6],
    ["ERR_STALE_BASE", 7],
    ["ERR_NEEDS_REVIEW", 7],
  ])("the error %s is %i", (code, exit) => {
    expect(exitOfError(new KernelError({ code, message: "x", outcome: "answered" }))).toBe(exit);
  });

  it("an answer that never came is no failure: nobody knows what happened", () => {
    const lost = { code: "ERR_CONNECTION_LOST", message: "x", outcome: "unknown_outcome" } as const;
    expect(exitOfError(new KernelError(lost))).toBe(7);
    expect(exitOfError(new Error("a mistake in this program"))).toBe(1);
  });
});

it("the last run is the last one of the person, however many the clock has started since", async () => {
  const at = await kernelHome();
  try {
    await expect(findRun(at.system, "last")).rejects.toThrow("there is no run yet");
    const { contract } = await submit(at.system, "run-mine");
    // More than one page of the list, and all of them younger.
    for (let n = 0; n < 501; n += 1) {
      const one = { ...contract, run_id: `run-cron-${n}` };
      await at.system.call("run.submit", { contract: one, origin_id: "cron_run" });
      await at.system.call("run.cancel", { run_id: one.run_id });
    }
    const { runs } = await at.system.call("run.list", { limit: 500 });
    expect(runs.map(({ run_id }) => run_id)).not.toContain("run-mine");
    expect(await findRun(at.system, "last")).toBe("run-mine");
  } finally {
    at.system.close();
    at.owner.close();
    await killKernel(at.kernel);
    await removeHomes();
  }
});

describe("the look", () => {
  it("counts columns, not letters", () => {
    // The second one has its accent as a sign of its own.
    expect([cells("καλημέρα"), cells("καλημε\u0301ρα"), cells("日本"), cells("👍")]).toEqual([
      8, 8, 4, 2,
    ]);
    expect(fit("Διόρθωσε το αρχείο", 10)).toBe("Διόρθωσε…");
    expect(fit("a\u001b[31mb\nc", 80)).toBe("a[31mb c");
    expect(wrapped("ένα δύο τρία τέσσερα", 10)).toBe("ένα δύο\nτρία\nτέσσερα");
  });

  it.each([40, 60, 80, 120])("a table keeps to %i columns", (width) => {
    const goal =
      "Διόρθωσε το τεστ που αποτυγχάνει και γράψε τι ήταν λάθος, με λίγα λόγια και παράδειγμα";
    const rows = [
      ["0123456789ab", "2026-12-23 20:15", "✓ succeeded", goal],
      ["ab", "2026-12-23 20:15", "? waiting approval", "x"],
    ];
    const lines = table(rows, width).split("\n");
    expect(Math.max(...lines.map(cells))).toBeLessThanOrEqual(width);
    expect(lines.join(" ")).toContain("Διόρθωσε το τεστ");
  });

  it("says times in words", () => {
    expect([duration(400), duration(59_000), duration(200_000), duration(7_500_000)]).toEqual([
      "0.4 s",
      "59 s",
      "3 min 20 s",
      "2 h 5 min",
    ]);
  });
});

describe("the program", () => {
  it("lists its commands and says what one takes, for people and for programs", async () => {
    for (const words of [[], ["--help"], ["help"]]) {
      const { exit, out } = await cli(words);
      expect(exit).toBe(0);
      for (const { name, isHidden } of COMMANDS) expect(out.includes(name)).toBe(isHidden !== true);
      expect(out).toContain("130  interrupted");
    }
    const one = await cli(["approve", "--help"]);
    expect(one.out).toContain(`${BRAND.command} approve ID [options]`);
    expect((await cli(["--help", "--json"])).json()).toMatchObject({
      exit_codes: { 5: "the budget is used up" },
    });
    expect((await cli(["--version", "--json"])).json()).toEqual({
      name: BRAND.command,
      version: "0.1.0",
      json_output: "1.0",
      plugin_sdk: "0.1.0",
      plugin_protocol: "1.0",
      deprecated: [],
    });
  });

  it("refuses what it does not know, and a program gets one JSON value for that too", async () => {
    const said = await cli(["dance"]);
    expect([said.exit, said.out]).toEqual([2, ""]);
    expect(said.err).toContain('there is no command "dance"');
    // Other programs have these words, so people try them. The answer says what does it here.
    for (const [word, instead] of [
      ["setup", "models add"],
      ["login", "key set"],
    ] as const)
      expect((await cli([word])).err).toContain(`${BRAND.command} ${instead}`);
    // A slip of the finger, or one letter too few: the answer names the command that is nearly the same, and no other word gets a guess.
    for (const [word, near] of [
      ["cost", "costs"],
      ["session", "sessions"],
      ["modles", "models"],
      ["doctr", "doctor"],
    ] as const)
      expect((await cli([word])).err).toContain(`Did you mean ${BRAND.command} ${near}?`);
    for (const word of ["dance", "ξ", "λογαριασμός"])
      expect((await cli([word])).err).not.toContain("Did you mean");
    const json = await cli(["dance", "--json"]);
    expect([json.exit, json.json()]).toEqual([
      2,
      { error: { code: "ERR_USAGE", message: expect.stringContaining("dance"), exit_code: 2 } },
    ]);
    expect((await cli(["history", "--limit", "many", "--json"])).exit).toBe(2);
  });

  it.each([
    [["plugin", "list"], "plugins"],
    [["mcp", "list"], "servers"],
    [["models", "list"], "models"],
    [["cron", "list"], "cron"],
  ])("shows the list that %j means", async (words, name) => {
    const helped = await cli([...words, "--help", "--json"]);
    expect([helped.exit, helped.json()]).toEqual([0, expect.objectContaining({ name })]);
  });

  it("leaves a task that is called list a task", async () => {
    const { command, rest } = (await find(["run", "list"])) ?? {};
    expect([command?.name, rest]).toEqual(["run", ["list"]]);
  });

  it("takes --json and --plain in front of the command as well: they are no command, and no word of the command is lost", async () => {
    const helped = await cli(["--json", "approve", "--help"]);
    expect(helped.err).not.toContain("there is no command");
    expect(helped.exit).toBe(0);
    expect(JSON.stringify(helped.json())).toContain("approve");
  });

  it("names no home folder of the person when it fails, also when the folder is behind a link", async () => {
    const top = mkdtempSync(join(tmpdir(), "home-"));
    const [real, link] = [join(top, "άτομο"), join(top, "link")];
    mkdirSync(real);
    symlinkSync(real, link);
    try {
      for (const place of [join(link, "nothing"), join(realpathSync(real), "nothing")]) {
        const { exit, out, err } = await cli(["import", place, "--json"], { env: { HOME: link } });
        expect(exit).toBe(2);
        expect(out + err).not.toContain(top);
        expect(JSON.parse(out).error.message).toContain("~/nothing is no folder");
      }
    } finally {
      rmSync(top, { recursive: true, force: true });
    }
  });

  it("begins no home when somebody only looks", async () => {
    const env = { APP_HOME: "/nowhere/at/all" };
    const said = await cli(["history"], { env });
    expect([said.exit, said.out]).toEqual([0, expect.stringContaining("Nothing here yet")]);
    expect((await cli(["sessions", "--json"], { env })).json()).toEqual({ sessions: [] });
  });

  it("says what to do when the kernel is not there", async () => {
    const env = { APP_HOME: "/nowhere/at/all", HARNESS_KERNEL_BIN: "/nowhere/kernel" };
    const said = await cli(["watch", "last"], { env });
    expect([said.exit, said.err]).toEqual([6, expect.stringContaining("cargo build")]);
  });
});
