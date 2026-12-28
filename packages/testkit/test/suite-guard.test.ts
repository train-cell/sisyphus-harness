/**
 * Proves that vitest.config.cts guards every test file (plan §13): planted attempts must fail a real run.
 * The planted files live in a temporary folder, so the run of this repository never sees them. All
 * targets are reserved addresses (RFC 5737).
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const GUARD = join(REPO, "packages/testkit/src/egress/guard.ts");
const ATTEMPT = `await fetch("http://192.0.2.1:9/").catch(() => {});`;

const PLANTED: Record<string, string> = {
  swallowed: `
    it("hides its attempt", async () => { ${ATTEMPT} });
    it("runs after it and is clean", () => {});`,
  imported: `
    ${ATTEMPT}
    it("does nothing itself", () => {});`,
  child: `
    import { spawnSync } from "node:child_process";
    it("starts a Node program that tries", () => {
      const run = spawnSync(process.execPath, ["--input-type=module", "-e", ${JSON.stringify(ATTEMPT)}]);
      expect(run.status).toBe(0);
    });`,
  worker: `
    import { SHARE_ENV, Worker } from "node:worker_threads";
    const code = 'fetch("http://192.0.2.1:8099/").catch(() => {});';
    const end = (worker) => new Promise((resolve) => worker.once("exit", resolve));
    it("runs code in a thread", async () => { await end(new Worker(code, { eval: true })); });
    it("gives the thread its own environment", async () => {
      await end(new Worker(code, { eval: true, env: {}, execArgv: [] }));
    });
    it("shares its environment", async () => {
      await end(new Worker(code, { eval: true, env: SHARE_ENV }));
    });
    it("runs a module in a thread", async () => {
      await end(new Worker(new URL("data:text/javascript," + encodeURIComponent(code))));
    });`,
  forgotten: `
    import { installEgressGuard } from ${JSON.stringify(GUARD)};
    it("has an own guard and does not read it", async () => {
      const own = installEgressGuard({ allowLoopbackPorts: [] });
      ${ATTEMPT}
      own.uninstall();
    });`,
  late: `
    import { afterAll } from "vitest";
    afterAll(async () => { ${ATTEMPT} });
    it("is clean", () => {});`,
  clean: `
    import { createServer } from "node:http";
    import { installEgressGuard } from ${JSON.stringify(GUARD)};
    it("talks to its own server", async () => {
      const server = createServer((_request, response) => response.end("ναι"));
      await new Promise((resolve, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", () => resolve(null)); });
      const port = (server.address() as { port: number }).port;
      expect(await (await fetch("http://127.0.0.1:" + port)).text()).toBe("ναι");
      await new Promise((resolve) => server.close(() => resolve(null)));
    });
    it("tests a guard of its own", async () => {
      const own = installEgressGuard({ allowLoopbackPorts: [] });
      ${ATTEMPT}
      expect(own.attempts).toHaveLength(1);
      own.uninstall();
    });
    it("gets the mock gateway", () => { expect(process.env.APP_GATEWAY_MODE).toBe("mock"); });`,
};

interface Report {
  testResults: Array<{
    name: string;
    status: string;
    assertionResults: Array<{ title: string; status: string; failureMessages: string[] }>;
  }>;
}

let folder = "";
let report: Report;
let exitCode: number | null = null;
let output = "";

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "planted-"));
  const tests = join(folder, "packages/planted/test");
  mkdirSync(tests, { recursive: true });
  symlinkSync(join(REPO, "node_modules"), join(folder, "node_modules"));
  for (const [name, body] of Object.entries(PLANTED))
    writeFileSync(
      join(tests, `${name}.test.ts`),
      `import { expect, it } from "vitest";\n${body}\n`,
    );
  const file = join(folder, "report.json");
  const run = spawnSync(
    join(REPO, "node_modules/.bin/vitest"),
    [
      "run",
      `--config=${join(REPO, "vitest.config.cts")}`,
      `--root=${folder}`,
      "--reporter=default",
      "--reporter=json",
      `--outputFile.json=${file}`,
    ],
    // A clean environment: the planted run must be guarded by the configuration, not by this run.
    { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" },
  );
  exitCode = run.status;
  output = run.stdout + run.stderr;
  report = JSON.parse(readFileSync(file, "utf8")) as Report;
}, 60_000);

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

function fileOf(name: string): Report["testResults"][number] {
  const found = report.testResults.find((item) => item.name.endsWith(`/${name}.test.ts`));
  if (found === undefined) throw new Error(`no result for ${name}: ${output}`);
  return found;
}

describe("the guard of the whole test run", () => {
  it("fails the run", () => {
    expect(exitCode).toBe(1);
    expect(report.testResults).toHaveLength(Object.keys(PLANTED).length);
  });

  it("fails the test that made the attempt, names the target and leaves the next test alone", () => {
    const [first, second] = fileOf("swallowed").assertionResults;
    expect(first).toMatchObject({ status: "failed" });
    expect(first?.failureMessages.join()).toMatch(/ERR_EGRESS_RECORDED.*fetch 192\.0\.2\.1:9/);
    expect(second).toMatchObject({ status: "passed" });
  });

  it.each(["imported", "child", "forgotten", "late"])("fails the file %s.test.ts", (name) => {
    expect(fileOf(name).status).toBe("failed");
  });

  it("fails each test whose worker thread tried it", () => {
    for (const { title, status, failureMessages } of fileOf("worker").assertionResults) {
      expect([title, status]).toEqual([title, "failed"]);
      expect(failureMessages.join()).toMatch(/ERR_EGRESS_RECORDED: 1 .*fetch 192\.0\.2\.1:8099/);
    }
  });

  it("lets loopback, guards of a test and the mock gateway work", () => {
    expect(fileOf("clean").assertionResults.map((item) => [item.title, item.status])).toEqual([
      ["talks to its own server", "passed"],
      ["tests a guard of its own", "passed"],
      ["gets the mock gateway", "passed"],
    ]);
  });
});

describe("this test run", () => {
  it("is guarded too", () => {
    expect(process.env.NODE_OPTIONS).toContain("/egress/preload.ts");
  });
});
