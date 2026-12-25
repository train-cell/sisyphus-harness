/**
 * The network probe of `scripts/demo.sh --blocked-network`, and the choice of the sandbox. No test here
 * leaves the machine: the outside half runs only under a real sandbox or with a function in its place.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dial, probeNetwork } from "../src/demo/probe.ts";

const DEMO = fileURLToPath(new URL("../../../scripts/demo.sh", import.meta.url));
const PROBE = new URL("../src/demo/probe.ts", import.meta.url).href;
const STAND_INS = fileURLToPath(new URL("./stand-ins", import.meta.url));
let folder = "";

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "probe-test-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

describe("network probe", () => {
  it("does not try the outside at all without a named sandbox, and never passes then", async () => {
    const hosts: string[] = [];
    const probe = await probeNetwork(null, async (host) => {
      hosts.push(host);
      return "connected";
    });
    expect(hosts).toEqual(["127.0.0.1"]);
    expect(probe).toEqual({ external: "not tried", loopback: "reachable", passed: false });
  });

  it("asks a reserved address that belongs to nobody (RFC 5737)", async () => {
    const hosts: string[] = [];
    await probeNetwork("macos-sandbox-exec", async (host) => {
      hosts.push(host);
      return "EPERM";
    });
    expect(hosts[0]).toBe("192.0.2.1");
  });

  // An open network gives no answer for a reserved address: a timeout must never look like a block.
  it.each([
    ["macos-sandbox-exec", "EPERM", true],
    ["macos-sandbox-exec", "timeout", false],
    ["macos-sandbox-exec", "connected", false],
    ["macos-sandbox-exec", "ENETUNREACH", false],
    ["linux-unshare-net", "ENETUNREACH", true],
    ["linux-unshare-net", "timeout", false],
    ["linux-unshare-net", "EPERM", false],
    ["linux-bwrap", "ENETUNREACH", true],
    ["linux-bwrap", "ECONNREFUSED", false],
  ])("under %s the answer %s passes: %s", async (sandbox, answer, passed) => {
    const probe = await probeNetwork(sandbox, async (host) =>
      host === "127.0.0.1" ? "connected" : answer,
    );
    expect(probe.passed).toBe(passed);
    expect(probe.external).toBe(passed ? `blocked (${answer})` : `not blocked (${answer})`);
  });

  it("does not pass when loopback is closed too: such a sandbox proves nothing", async () => {
    const probe = await probeNetwork("macos-sandbox-exec", async () => "EPERM");
    expect(probe).toEqual({
      external: "blocked (EPERM)",
      loopback: "not reachable (EPERM)",
      passed: false,
    });
  });

  it("refuses a sandbox that it does not know", async () => {
    await expect(probeNetwork("a-promise")).rejects.toMatchObject({ code: "ERR_DEMO_SANDBOX" });
  });

  it("says timeout when nobody answers", async () => {
    // stands in: an address that never answers, because a test sends nothing into the network.
    vi.spyOn(net, "connect").mockReturnValue(new net.Socket());
    expect(await dial("192.0.2.1", 443, 20)).toBe("timeout");
  });
});

/** Runs the probe in a real macOS sandbox with this profile. */
function probeUnder(profile: string, sandbox: string): { status: number | null; stdout: string } {
  const script = `import { probeNetwork } from ${JSON.stringify(PROBE)};
    console.log(JSON.stringify(await probeNetwork(${JSON.stringify(sandbox)})));`;
  return spawnSync(
    "/usr/bin/sandbox-exec",
    ["-p", profile, process.execPath, "--input-type=module", "-e", script],
    { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" },
  );
}

describe.runIf(process.platform === "darwin")("network probe in a real macOS sandbox", () => {
  const closed = "(version 1)(allow default)(deny network*)";

  it("reports a sandbox without loopback instead of crashing", () => {
    const run = probeUnder(closed, "macos-sandbox-exec");
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({
      external: "blocked (EPERM)",
      loopback: "not reachable (EPERM)",
      passed: false,
    });
  });

  it("does not believe a wrong name: the refusal must be the one of that sandbox", () => {
    const run = probeUnder(closed, "linux-unshare-net");
    expect(JSON.parse(run.stdout)).toMatchObject({
      external: "not blocked (EPERM)",
      passed: false,
    });
  });
});

/** The programs in stand-ins/ take the place of the ones of a Linux system. Each writes its call to a log. */
describe("scripts/demo.sh --blocked-network on Linux (the choice only; the real run needs Linux)", () => {
  function runWith(programs: Record<string, string>): {
    status: number | null;
    stderr: string;
    log: string;
  } {
    const log = join(folder, "log");
    const all = {
      uname: "echo Linux",
      node: `case "$*" in *versions*) exit 0;; esac; echo "node sandbox=$HARNESS_DEMO_SANDBOX $*" >> "${log}"`,
      ...programs,
    };
    for (const [name, body] of Object.entries(all)) {
      writeFileSync(join(folder, `${name}.sh`), `${body.replaceAll("LOG", `"${log}"`)}\n`);
    }
    const run = spawnSync("/bin/bash", [DEMO, "--blocked-network"], {
      env: { PATH: `${STAND_INS}:/usr/bin:/bin`, TMPDIR: folder },
      encoding: "utf8",
    });
    return { ...run, log: existsSync(log) ? readFileSync(log, "utf8") : "" };
  }

  const bwrap = `echo "bwrap $*" >> LOG; while [ "$1" != "--" ]; do shift; done; shift; exec "$@"`;
  const unshare = `echo "unshare $*" >> LOG; [ "$1" = "-rn" ] || exit 9; shift; exec "$@"`;
  const ip = `echo "ip $*" >> LOG`;

  it("takes bwrap first, which starts the loopback interface itself, and lets it write in TMPDIR", () => {
    const run = runWith({ bwrap, unshare, ip });
    expect(run.status).toBe(0);
    const calls = run.log.trim().split("\n");
    expect(calls.at(-1)).toMatch(/^node sandbox=linux-bwrap .*main\.ts --blocked-network$/);
    expect(calls.at(-2)).toContain("--unshare-net");
    expect(calls.at(-2)).toContain(`--bind ${folder} ${folder}`);
    expect(run.log).not.toContain("unshare -rn");
  });

  it("with unshare, switches the loopback interface on before the demo starts", () => {
    const run = runWith({ bwrap: "exit 1", unshare, ip });
    expect(run.status).toBe(0);
    const calls = run.log.trim().split("\n");
    expect(calls.at(-1)).toMatch(/^node sandbox=linux-unshare-net .*main\.ts --blocked-network$/);
    expect(calls.at(-2)).toBe("ip link set lo up");
  });

  it.each([
    ["neither program works", { bwrap: "exit 1", unshare: "exit 1", ip }],
    ["the loopback interface cannot be switched on", { bwrap: "exit 1", unshare, ip: "exit 2" }],
  ])("exits 6 and runs nothing when %s", (_title, programs) => {
    const run = runWith(programs);
    expect(run.status).toBe(6);
    expect(run.stderr).toContain("the demo did not run");
    expect(run.log).not.toContain("node sandbox");
  });
});
