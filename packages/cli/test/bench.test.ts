/** `bench hardware` against the real kernel: what it says, what it keeps, what it waits for, and what is left when it is stopped. */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { hostname, tmpdir, totalmem, userInfo } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { type ContractTypes, validate } from "@harness/protocol";
import { afterEach, describe, expect, it } from "vitest";
import {
  kernelBinary,
  killKernel,
  removeHomes,
} from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import { secondsOf } from "../src/bench/hardware/measure.ts";
import { benchHardware, hardwareBench } from "../src/commands/bench.ts";
import { cli } from "./support/terminal.ts";

/** The words of all processes of a busy computer are more than the usual megabyte, and a part of them would hide one. */
const ALL_PROCESSES = 64 * 1024 * 1024;

type HardwareProfile = ContractTypes["HardwareProfile"];

const PROGRAM = join(import.meta.dirname, "../src/bin.ts");
const kernels: KernelHome[] = [];
const folders: string[] = [];
const programs = new Set<ChildProcess>();

afterEach(async () => {
  for (const program of programs) program.kill("SIGKILL");
  programs.clear();
  for (const at of kernels.splice(0)) {
    at.system.close();
    at.owner.close();
    await killKernel(at.kernel);
  }
  await removeHomes();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A kernel, and an empty folder for whatever is only temporary. */
async function around(): Promise<{
  at: KernelHome;
  temporary: string;
  env: Record<string, string>;
}> {
  const at = await kernelHome();
  kernels.push(at);
  const temporary = mkdtempSync(join(tmpdir(), "b-"));
  folders.push(temporary);
  const { PATH = "", HOME = "" } = process.env;
  const env = {
    PATH,
    HOME,
    TMPDIR: temporary,
    APP_HOME: at.home,
    HARNESS_KERNEL_BIN: kernelBinary(),
  };
  return { at, temporary, env };
}

/** The kernel of a computer with this load that the test describes, in the files that Linux has. */
async function onMachine<T>(load: string, work: () => Promise<T>): Promise<T> {
  const folder = mkdtempSync(join(tmpdir(), "m-"));
  folders.push(folder);
  mkdirSync(join(folder, "proc"));
  writeFileSync(
    join(folder, "proc/meminfo"),
    `MemTotal: ${totalmem() / 1024} kB\nMemAvailable: ${totalmem() / 2048} kB\n`,
  );
  writeFileSync(join(folder, "proc/loadavg"), `${load} 0.05 0.01 1/500 12345\n`);
  mkdirSync(join(folder, "sys/class/power_supply"), { recursive: true });
  process.env.HARNESS_SENSORS = folder;
  try {
    return await work();
  } finally {
    delete process.env.HARNESS_SENSORS;
  }
}

/** Every process whose words name this folder. */
function processesOf(folder: string): string[] {
  const all = execFileSync("ps", ["-Axo", "pid=,command="], {
    encoding: "utf8",
    maxBuffer: ALL_PROCESSES,
  });
  return all.split("\n").filter((line) => line.includes(folder));
}

async function until(is: () => boolean): Promise<void> {
  while (!is()) await new Promise((done) => setTimeout(done, 5));
}

/** The program as its own process and with a process group of its own, as a terminal starts it. */
function start(words: readonly string[], env: Readonly<Record<string, string>>) {
  const child = spawn(process.execPath, [PROGRAM, ...words], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
    detached: true,
  });
  programs.add(child);
  let text = "";
  child.stderr.setEncoding("utf8").on("data", (piece: string) => {
    text += piece;
  });
  const said = () => text;
  const ended = once(child, "close");
  const says = async (words: string) => {
    await until(() => text.includes(words) || child.exitCode !== null);
    expect(text).toContain(words);
  };
  return { child, ended, said, says };
}

/** The real command, with less of everything: a test asks whether it works and not how fast the computer is. */
const quick = hardwareBench({ window: 20, rounds: 2, starts: 2, climbs: 1, seconds: 45 });
async function quickly<T>(work: () => Promise<T>): Promise<T> {
  const full = { ...benchHardware };
  Object.assign(benchHardware, quick);
  try {
    return await work();
  } finally {
    Object.assign(benchHardware, full);
  }
}

describe("bench hardware", () => {
  it("measures, keeps the profile in the kernel, and leaves nothing behind", {
    timeout: 60_000,
  }, async () => {
    // Its room does not change while the test runs, so the limits are what the kernel then keeps.
    const { at, temporary, env } = await onMachine("0.00", around);
    let asked = 0;
    const server = createServer((_, answer) => {
      asked += 1;
      answer.end("{}");
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    mkdirSync(join(at.home, "config"), { recursive: true, mode: 0o700 });
    writeFileSync(join(at.home, "config/models.json"), JSON.stringify({ ask_ports: [port] }));

    const said = await quickly(() => cli(["bench", "hardware", "--now", "--json"], { env }));
    server.close();
    expect(said.err).toMatch(/Processor.*Measured in/s);
    expect(said.exit).toBe(0);
    const profile = said.json() as HardwareProfile;
    expect(validate("HardwareProfile", profile)).toBeNull();
    for (const { reading_id: id, value } of profile.readings) {
      const why = profile.reasons.find((one) => one.limit === null && one.reading_id === id);
      if (value === null) expect(why?.text, id).toMatch(/\.$/);
      else expect(value, id).toBeGreaterThanOrEqual(0);
    }
    const values = new Map(profile.readings.map(({ reading_id: id, value }) => [id, value]));
    for (const id of [
      ...["cpu_one_core", "cpu_all_cores", "memory_speed", "disk_write", "process_start"],
      ...[
        "sandbox_start",
        "ledger_commit",
        "test_jobs_at_once",
        "sandboxes_at_once",
        "memory_free",
      ],
    ])
      expect(values.get(id), `${id}: ${JSON.stringify(profile.reasons)}`).toBeGreaterThan(0);

    const { newest, at_once } = await at.owner.call("ability.hardware", {});
    expect(newest).toMatchObject({ profile, changed: [] });
    const { local_model_bytes: _, ...numbers } = profile.limits;
    expect(at_once).toEqual({ basis: "measured", ...numbers });
    // Nothing of the measurement is in the ledger of the person: no session, no run.
    expect((await at.system.call("ledger.session_list", {})).sessions).toEqual([]);
    expect(asked, "no model server was asked for anything").toBe(0);
    const name = hostname().split(".")[0] ?? "";
    for (const secret of [name, userInfo().username, temporary, at.home])
      expect(JSON.stringify(profile).toLowerCase()).not.toContain(secret.toLowerCase());
    expect([readdirSync(temporary), processesOf(temporary)]).toEqual([[], []]);
  });

  it.each(["Processor …", "Start of a sandbox …", "Sandboxes at once …"])(
    "Ctrl-C at '%s' ends it within a second, without a file or a process",
    { timeout: 270_000 },
    async (moment) => {
      const { at, temporary, env } = await around();
      const took: number[] = [];
      // A full computer only adds to this time. So the shortest of three says how long the program itself takes.
      while (took.length < 3 && took.every((ms) => ms >= 1000)) {
        const { child, ended, says } = start(["bench", "hardware", "--now"], env);
        await says(moment);
        await until(() => processesOf(temporary).length > 0 || child.exitCode !== null);
        const began = performance.now();
        // A terminal sends it to the whole group, so the programs of the measurement get it too.
        process.kill(-(child.pid ?? 0), "SIGINT");
        expect(await ended).toEqual([130, null]);
        took.push(performance.now() - began);
        expect([readdirSync(temporary), processesOf(temporary)]).toEqual([[], []]);
        expect((await at.owner.call("ability.hardware", {})).newest).toBeNull();
      }
      expect(Math.min(...took), `${took}`).toBeLessThan(1000);
    },
  );

  it.each([
    ["a closed window", "Sandboxes at once …", "SIGHUP", 129],
    ["a closed window earlier", "Disk …", "SIGHUP", 129],
    ["a polite request to end", "Sandboxes at once …", "SIGTERM", 130],
  ] as const)(
    "%s at '%s' leaves no file and no process either",
    { timeout: 90_000 },
    async (_name, moment, signal, exit) => {
      const { temporary, env } = await around();
      const { child, ended, says } = start(["bench", "hardware", "--now"], env);
      await says(moment);
      await until(() => processesOf(temporary).length > 0 || child.exitCode !== null);
      child.kill(signal);
      expect(await ended).toEqual([exit, null]);
      await until(() => processesOf(temporary).length === 0);
      expect(readdirSync(temporary)).toEqual([]);
    },
  );

  /** Nobody can clean up behind SIGKILL. So its programs end by themselves, and the next measurement removes the folder. */
  it("when it is killed its kernel and its sandboxes end too", { timeout: 90_000 }, async () => {
    const { temporary, env } = await around();
    const { child, ended, says } = start(["bench", "hardware", "--now"], env);
    await says("Sandboxes at once …");
    await until(() => processesOf(temporary).some((line) => line.includes("--app-home")));
    child.kill("SIGKILL");
    expect(await ended).toEqual([null, "SIGKILL"]);
    await until(() => processesOf(temporary).length === 0);
    expect(readdirSync(temporary)).toHaveLength(1);
    const next = start(["bench", "hardware", "--now"], env);
    await next.says("Processor …");
    next.child.kill("SIGINT");
    await next.ended;
    expect(readdirSync(temporary)).toEqual([]);
  });

  it("waits while the computer is busy, says for what, and goes on with --now", async () => {
    await onMachine("4000.00", async () => {
      const { temporary, env } = await around();
      const waits = start(["bench", "hardware"], env);
      await waits.says("Waiting, because other programs keep the processor busy");
      expect([waits.said(), readdirSync(temporary)]).toEqual([
        expect.stringContaining("bench hardware --now"),
        [],
      ]);
      waits.child.kill("SIGINT");
      expect(await waits.ended).toEqual([130, null]);
      expect(waits.said()).not.toContain("Processor …");
      const goes = start(["bench", "hardware", "--now"], env);
      await goes.says("Processor …");
      goes.child.kill("SIGINT");
      await goes.ended;
      expect(goes.said()).not.toContain("Waiting");
      expect(readdirSync(temporary)).toEqual([]);
    });
  });

  /** Each of the two would measure the work of the other one, and the last to end would keep its numbers. */
  it("a second one at the same time says so and stops, also in another home", async () => {
    const { at, temporary, env } = await around();
    const { env: ofOther } = await around();
    const first = start(["bench", "hardware", "--now"], env);
    await first.says("Processor …");
    const folders = readdirSync(temporary);
    for (const own of [env, { ...ofOther, TMPDIR: temporary }]) {
      const second = await cli(["bench", "hardware", "--now"], { env: own });
      expect([second.exit, second.err]).toEqual([6, expect.stringMatching(/another measurement/)]);
      expect(second.err).not.toContain("Processor …");
      expect(readdirSync(temporary)).toEqual(folders);
    }
    expect((await at.owner.call("ability.hardware", {})).newest).toBeNull();
    first.child.kill("SIGINT");
    await first.ended;
    // The first one is over, so the next one begins.
    const next = start(["bench", "hardware", "--now"], env);
    await next.says("Processor …");
    next.child.kill("SIGINT");
    await next.ended;
  });

  it("refuses words that it does not know", async () => {
    const { env } = await around();
    expect((await cli(["bench", "hardware", "--faster"], { env })).exit).toBe(2);
  });
});

describe("what dd says about itself", () => {
  it.each([
    ["macOS", "268435456 bytes transferred in 0.030049 secs (8933257546 bytes/sec)", 0.030049],
    ["Linux", "268435456 bytes (268 MB, 256 MiB) copied, 0.0301 s, 8.9 GB/s", 0.0301],
    ["Linux, very fast", "4096 bytes (4.1 kB, 4.0 KiB) copied, 9.1e-05 s, 45 MB/s", 9.1e-5],
    ["something else", "it worked", null],
  ])("%s", (_name, said, seconds) => {
    expect(secondsOf(said)).toBe(seconds);
  });
});
