/**
 * The whole demo: its verdict, its exit codes (plan H12) and its report. Nothing here is told that the
 * run was good: each test changes the data of the demo or its surroundings, and reads what comes out.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compactHistory } from "../src/demo/compaction.ts";
import { type MainOptions, main } from "../src/demo/main.ts";
import { type DemoReport, failuresOf, renderJson, renderText } from "../src/demo/report.ts";
import { runDemo } from "../src/demo/run-demo.ts";
import { DATA } from "./demo-support.ts";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const MAIN = "packages/testkit/src/demo/main.ts";
let folder = "";
let good: DemoReport;

beforeAll(async () => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "run-demo-test-")));
  good = await runDemo({ data: DATA, blockedNetwork: false, sandbox: null });
});

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

interface Outcome {
  code: number;
  text: string;
  errors: string;
}

async function runMain(args: string[], options: Partial<MainOptions> = {}): Promise<Outcome> {
  const outcome: Outcome = { code: -1, text: "", errors: "" };
  outcome.code = await main(args, {
    data: DATA,
    sandbox: null,
    print: (text) => {
      outcome.text += text;
    },
    printError: (text) => {
      outcome.errors += text;
    },
    ...options,
  });
  return outcome;
}

/** A copy of the demo data with one file changed. */
function changedData(name: string, rel: string, change: (text: string) => string): string {
  const data = join(folder, name);
  cpSync(DATA, data, { recursive: true });
  writeFileSync(join(data, rel), change(readFileSync(join(data, rel), "utf8")));
  return data;
}

function failures(text: string): string[] {
  return text
    .split("\n")
    .filter((line) => line.startsWith("FAIL "))
    .map((line) => line.slice(5));
}

describe("the demo passes", () => {
  it("shows a project, cost units, checks, one receipt and both scores", () => {
    const text = renderText(good);
    expect(good.failures).toEqual([]);
    for (const part of [
      "REPLAY, not a real model",
      "Project: work/notes-api · branch fix/pagination-bug",
      "Checks: chk-1 passed (node --test: pass 3, fail 0)",
      "input 14600 tokens · fresh 5600 tokens · cached 9000 tokens · output 575 tokens",
      "cost unknown (the cassette has no price)",
      "Receipt: 1 ResultReceipt, valid, terminal succeeded",
      "6 of 6 answers delivered, nothing tried to leave the machine",
      "correct: pass (no reasons) as expected",
      "worse: fail (SCOPE_LOST_AFTER_COMPACTION, WRONG_PROJECT_EDITED) as expected",
      "Result: ok",
    ])
      expect(text).toContain(part);
  });

  it("twice with the same report, apart from the time", async () => {
    const again = await runDemo({ data: DATA, blockedNetwork: false, sandbox: null });
    expect({ ...again, timing: null }).toEqual({ ...good, timing: null });
  });

  it("makes no claim about a model, in text and in JSON", () => {
    expect(renderText(good)).toContain("not how well a model performs");
    expect(JSON.parse(renderJson(good)).notice).toContain("REPLAY, not a real model");
  });
});

describe("the demo fails with exit code 1 when", () => {
  it.each([
    ["a test of the project tries to reach the network", "test/paginate.test.js"],
    ["the code of the other project does", "src/paginate.js"],
  ])("%s, also when it hides the error", async (_title, rel) => {
    const project = rel.startsWith("test") ? "notes-api-work" : "notes-api-archive";
    const data = changedData(`egress-${project}`, `templates/${project}/${rel}`, (text) =>
      text.concat('\nawait fetch("http://192.0.2.1:9/").catch(() => {});\n'),
    );
    const { code, text } = await runMain([], { data });
    expect(code).toBe(1);
    expect(failures(text)).toEqual([
      expect.stringMatching(/^ERR_EGRESS_RECORDED.*fetch 192\.0\.2\.1:9/),
    ]);
    expect(text).toContain("Result: FAILED");
  });

  it("the demo program itself tries to reach the network", async () => {
    const { code, text } = await runMain([], {
      compact: (pinned, summary) => {
        // intentionally ignored: the demo must notice an attempt whose error the program hid.
        fetch("http://192.0.2.1:9/").catch(() => undefined);
        return compactHistory(pinned, summary);
      },
    });
    expect(code).toBe(1);
    expect(failures(text)).toEqual([expect.stringMatching(/^ERR_EGRESS_RECORDED/)]);
  });

  it("the compaction loses the pinned state", async () => {
    const { code, text } = await runMain([], {
      compact: (pinned, summary) => compactHistory(pinned, summary).slice(1),
    });
    expect(code).toBe(1);
    expect(failures(text)).toEqual([
      "phase c: pinned_state_kept",
      "phase d: pinned_state_sent",
      "correct was not graded as expected",
      "worse was not graded as expected",
    ]);
  });

  it("a second receipt lies next to the first", async () => {
    const { code, text } = await runMain([], {
      compact: (pinned, summary) => {
        const root = (JSON.parse(pinned) as { repo_root: string }).repo_root;
        writeFileSync(join(dirname(dirname(dirname(root))), "run", "receipt-2.json"), "{}");
        return compactHistory(pinned, summary);
      },
    });
    expect(code).toBe(1);
    expect(failures(text)).toEqual(["2 receipts instead of one"]);
  });

  it("the worse candidate gets a good grade", async () => {
    const data = changedData("same", "cassettes/worse.json", () =>
      readFileSync(join(DATA, "cassettes/correct.json"), "utf8"),
    );
    const { code, text } = await runMain([], { data });
    expect(code).toBe(1);
    expect(failures(text)).toEqual(["worse was not graded as expected"]);
  });

  it("the fix does not fix the bug", async () => {
    const data = changedData("no-fix", "cassettes/correct.json", (text) =>
      text
        .replace('\\"start + size\\"', '\\"start + 1\\"')
        .replace('start + size\\"}', 'start + 1\\"}'),
    );
    const { code, text } = await runMain([], { data });
    expect(code).toBe(1);
    expect(failures(text)).toEqual(
      expect.arrayContaining([
        "phase b: test_passed_after",
        "check chk-1: failed",
        "the run ended as failed",
        "correct was not graded as expected",
      ]),
    );
  });

  it("the cassette is too short: the run ends with the reason", async () => {
    const data = changedData("short", "cassettes/correct.json", (text) => {
      const cassette = JSON.parse(text) as { turns: unknown[] };
      return JSON.stringify({ ...cassette, turns: cassette.turns.slice(0, 3) });
    });
    const outcome = await runMain([], { data });
    expect(outcome).toMatchObject({ code: 1, text: "" });
    expect(outcome.errors).toMatch(/^ERR_REPLAY_EXHAUSTED/);
  });
});

/** The good report with one thing wrong, and what the verdict must say about it. */
const WRONG: Array<[failure: string, change: (report: DemoReport) => void]> = [
  ["not all four phases ran", (report) => report.phases.pop()],
  [
    "phase b: one_edit_in_project",
    (report) => {
      const [, b] = report.phases;
      if (b !== undefined) b.checks = { ...b.checks, one_edit_in_project: false };
    },
  ],
  [
    "no acceptance check ran",
    (report) => {
      report.checks = [];
    },
  ],
  ["check chk-1: failed", (report) => Object.assign(report.checks[0] ?? {}, { outcome: "failed" })],
  ["0 receipts instead of one", (report) => Object.assign(report.receipts, { count: 0 })],
  ["2 receipts instead of one", (report) => Object.assign(report.receipts, { count: 2 })],
  ["the receipt is not valid", (report) => Object.assign(report.receipts, { valid: false })],
  [
    "the run ended as cancelled",
    (report) => Object.assign(report.receipts, { terminalState: "cancelled" }),
  ],
  ["1 turns played out of order", (report) => Object.assign(report.turns, { outOfOrder: 1 })],
  ["21 of 22 turns played", (report) => Object.assign(report.turns, { played: 21 })],
  [
    "nothing was scored",
    (report) => {
      report.scores = [];
    },
  ],
  [
    "worse was not graded as expected",
    (report) => Object.assign(report.scores[1] ?? {}, { asExpected: false }),
  ],
  ["an answer was not delivered", (report) => Object.assign(report.channel, { delivered: 5 })],
  ["something left", (report) => Object.assign(report.channel, { outgoing: "something left" })],
  [
    "the network is not blocked",
    (report) => Object.assign(report.network, { requested: true, passed: false }),
  ],
];

describe("the verdict", () => {
  it("is good for the good report", () => {
    expect(failuresOf(good)).toEqual([]);
  });

  it.each(WRONG)("says: %s", (failure, change) => {
    const report = structuredClone(good);
    change(report);
    expect(failuresOf(report)).toEqual([failure]);
    const judged = { ...report, failures: failuresOf(report) };
    expect(renderText(judged)).toContain(`FAIL ${failure}\nResult: FAILED`);
    expect(JSON.parse(renderJson(judged))).toMatchObject({ ok: false, failures: [failure] });
  });

  it("says why a cost is unknown", () => {
    const report = structuredClone(good);
    Object.assign(report.cost, { fresh: null, cached: null, source: "dated_price_table" });
    expect(renderText(report)).toContain("input 14600 tokens · fresh unknown · cached unknown");
    expect(renderText(report)).toContain("cost unknown (a token count or its price is unknown)");
  });
});

interface Program {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Starts a program with nothing but this environment. */
function start(command: string, args: string[], env: Record<string, string>): Program {
  return spawnSync(command, args, { env, encoding: "utf8", cwd: folder });
}

/** A folder with these programs in it and nothing else, for a PATH where something is missing. */
function binWith(name: string, programs: string[]): string {
  const bin = join(folder, name);
  mkdirSync(bin);
  for (const program of programs) {
    const found = spawnSync("/usr/bin/which", [program], { encoding: "utf8" }).stdout.trim();
    symlinkSync(program === "node" ? process.execPath : found, join(bin, program));
  }
  return bin;
}

describe("exit codes of the program", () => {
  const demo = join(REPO, "scripts/demo.sh");
  const path = `${dirname(process.execPath)}:/usr/bin:/bin`;

  it("2 for an unknown argument, from the program and from the script", () => {
    const direct = start(process.execPath, [join(REPO, MAIN), "--fast"], { PATH: path });
    expect([direct.status, direct.stdout]).toEqual([2, ""]);
    expect(direct.stderr).toMatch(/^ERR_DEMO_ARGS: unknown argument --fast/);
    expect(start("/bin/bash", [demo, "--fast"], { PATH: path }).status).toBe(2);
  });

  it("6 when the sandbox is missing: it never pretends that the network is blocked", async () => {
    const direct = start(process.execPath, [join(REPO, MAIN), "--blocked-network"], { PATH: path });
    expect([direct.status, direct.stdout]).toEqual([6, ""]);
    expect(direct.stderr).toMatch(/^ERR_DEMO_SANDBOX/);
    const unknown = await runMain(["--blocked-network"], { sandbox: "a-promise" });
    expect(unknown).toMatchObject({ code: 6, text: "" });
  });

  it("6 when git or Node is missing", () => {
    const noGit = binWith("no-git", ["node", "dirname"]);
    const noNode = binWith("no-node", ["git", "dirname"]);
    const direct = start(process.execPath, [join(REPO, MAIN)], { PATH: noGit });
    expect([direct.status, direct.stderr]).toEqual([
      6,
      "ERR_WORLD_GIT_MISSING: the synthetic world needs git\n",
    ]);
    for (const [bin, word] of [
      [noGit, "git"],
      [noNode, "Node"],
    ] as const) {
      const run = start("/bin/bash", [demo], { PATH: bin });
      expect(run.status).toBe(6);
      expect(run.stderr).toContain(`${word} is not installed`);
    }
  });

  it("6 when Node is too old", () => {
    const bin = binWith("old-node", ["git", "dirname"]);
    writeFileSync(join(bin, "node"), "#!/bin/sh\nexit 1\n");
    chmodSync(join(bin, "node"), 0o755);
    const run = start("/bin/bash", [demo], { PATH: bin });
    expect([run.status, run.stderr]).toEqual([
      6,
      "scripts/demo.sh: this is not Node 26 or newer, so the demo did not run.\n",
    ]);
  });
});

/** A checkout in this folder: real copies of what the demo needs, and the installed packages by link. */
function checkout(root: string): string {
  const parts = ["packages/testkit", "packages/protocol", "evals/dev/demo", "scripts/demo.sh"];
  for (const part of parts)
    cpSync(join(REPO, part), join(root, part), {
      recursive: true,
      filter: (path) => !path.endsWith("node_modules"),
    });
  return root;
}

describe("the demo in other surroundings", () => {
  const path = `${dirname(process.execPath)}:/usr/bin:/bin`;

  it("6 when the packages are not installed, with the way to install them", () => {
    const root = checkout(join(folder, "fresh"));
    const run = start("/bin/bash", [join(root, "scripts/demo.sh")], { PATH: path });
    expect(run.status).toBe(6);
    expect(run.stderr).toContain("run scripts/setup.sh");
  });

  // The macOS half of H14:P0 "in a clean profile". The network is blocked by the real sandbox.
  it.runIf(process.platform === "darwin")(
    "passes in a clean profile, from a folder with spaces and Greek letters, without a network",
    () => {
      const root = checkout(join(folder, "ο φάκελός μου"));
      for (const name of ["testkit", "protocol"])
        symlinkSync(
          join(REPO, "packages", name, "node_modules"),
          join(root, "packages", name, "node_modules"),
        );
      const home = join(folder, "empty home");
      const temporary = join(folder, "tmp");
      mkdirSync(home);
      mkdirSync(temporary);
      const env = { PATH: path, HOME: home, TMPDIR: temporary, NODE_OPTIONS: "--no-such-option" };
      const args = [join(root, "scripts/demo.sh"), "--blocked-network", "--json"];
      const run = start("/bin/bash", args, env);
      expect(run.stderr).toBe("");
      expect(run.status).toBe(0);
      const report = JSON.parse(run.stdout) as Record<string, unknown>;
      expect(report).toMatchObject({
        ok: true,
        receipts: { count: 1, valid: true },
        network: { mechanism: "macos-sandbox-exec", external: "blocked (EPERM)", passed: true },
      });
      // Nothing is left behind, and nothing private is in the report.
      expect(readdirSync(home)).toEqual([]);
      expect(readdirSync(temporary)).toEqual([]);
      expect(run.stdout).not.toContain(homedir());
      expect(run.stdout).not.toContain(folder);
    },
  );

  it("runs through a link to the checkout", () => {
    const link = join(folder, "link");
    symlinkSync(REPO, link);
    const run = start("/bin/bash", [join(link, "scripts/demo.sh")], { PATH: path });
    expect([run.status, run.stderr]).toEqual([0, ""]);
    expect(run.stdout).toContain("Result: ok");
  });
});
