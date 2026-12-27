/**
 * What the children of the lasting program do when the program is killed (coordinator item 2). Both parts run the real programs:
 * (1) a real `gateway` started with an input pipe, which ends when the pipe closes, so that a gateway whose parent is gone ends by itself;
 * (2) a real `daemon start` with the WhatsApp switch on, whose gateway child is a real process in the mock mode, pointed at an address that
 * nothing answers (so it keeps trying and stays up); the program is killed with SIGKILL, and a new `daemon start` is made. Nothing here
 * signals a program that the test did not start: the program and its child are the ones that the test started or that the program recorded.
 * stands in: the WhatsApp service, which needs an account and a phone; nothing answers at the mock address, so the child keeps retrying.
 */
import { execFileSync, spawn } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kernelBinary, killKernel } from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import { PROGRAM } from "../src/daemon/spawn.ts";
import { readState } from "../src/daemon/state.ts";
import { WHATSAPP } from "../src/work/flags.ts";
import { programEnded, removeOwnHome } from "./support/daemon-home.ts";
import { cli } from "./support/terminal.ts";

let at: KernelHome;
let env: Record<string, string>;

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // intentionally ignored: process.kill with signal 0 throws when no process has that pid, which is the answer "not alive".
    return false;
  }
};
async function until(condition: () => boolean, what: string, withinMs: number): Promise<void> {
  for (const deadline = Date.now() + withinMs; !condition(); ) {
    if (Date.now() > deadline) throw new Error(`still not: ${what}`);
    await sleep(100);
  }
}
/** The gateway children of one program: the ones the program started, by their parent and by the input-pipe option that only it gives. */
const gatewayChildrenOf = (program: number): number[] =>
  execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" })
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((cells) => Number(cells[1]) === program && cells.includes("--stop-when-stdin-closes"))
    .map((cells) => Number(cells[0]));

beforeAll(async () => {
  process.env.HARNESS_KERNEL_BIN = kernelBinary();
  at = await kernelHome();
  env = {
    APP_HOME: at.home,
    HARNESS_KERNEL_BIN: kernelBinary(),
    APP_GATEWAY_MODE: "mock",
    APP_WHATSAPP_OWNER: "15555550100",
    APP_WHATSAPP_ACCOUNT: "15555550101",
    APP_WHATSAPP_MOCK_URL: "http://127.0.0.1:9",
  };
});

afterAll(async () => {
  await cli(["daemon", "stop"], { env });
  await programEnded(at.home);
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  removeOwnHome(at.home);
});

describe("the children of the lasting program when it is killed (coordinator item 2)", () => {
  it("(1) a gateway ends by itself when the pipe of its input closes, which is what a killed parent leaves", async () => {
    await at.owner.call("flags.set", {
      flag_id: "gateway.api",
      model_id: "*",
      value: { kind: "switch", value: true },
      default_value: { kind: "switch", value: false },
      proven_benefit: false,
    });
    const gateway = spawn(
      process.execPath,
      [
        PROGRAM,
        "gateway",
        "--project",
        at.home,
        "--port",
        "0",
        "--hooks-port",
        "0",
        "--stop-when-stdin-closes",
      ],
      { env, stdio: ["pipe", "pipe", "pipe"] },
    );
    let said = "";
    gateway.stdout.on("data", (piece: Buffer) => (said += piece.toString()));
    gateway.stderr.on("data", (piece: Buffer) => (said += piece.toString()));
    await until(() => said.includes("local API"), "the gateway says its API is up", 60_000);
    const ended = new Promise<number | null>((done) => gateway.once("exit", (code) => done(code)));
    gateway.stdin.end();
    expect(await Promise.race([ended, sleep(15_000).then(() => "still running")])).toBe(0);
  });

  it("(2) killed with SIGKILL, the daemon's gateway child ends, and a new start never has two gateways of this home", async () => {
    await at.owner.call("flags.set", {
      flag_id: WHATSAPP.flag_id,
      model_id: "*",
      value: { kind: "switch", value: true },
      default_value: { kind: "switch", value: false },
      proven_benefit: false,
    });
    expect((await cli(["daemon", "start"], { env })).exit).toBe(0);
    await until(
      () => readState(at.home)?.channels?.whatsapp?.running === true,
      "the channel child runs",
      60_000,
    );
    const first = readState(at.home) as {
      pid: number;
      channels?: { whatsapp?: { pid: number | null } };
    };
    const child = first.channels?.whatsapp?.pid ?? -1;
    expect(alive(child)).toBe(true);
    process.kill(first.pid, "SIGKILL");
    await until(() => !alive(child), "the orphaned child has ended", 20_000);
    expect(gatewayChildrenOf(first.pid)).toEqual([]);

    expect((await cli(["daemon", "start"], { env })).exit).toBe(0);
    await until(
      () => readState(at.home)?.channels?.whatsapp?.running === true,
      "the new child runs",
      60_000,
    );
    const second = readState(at.home) as { pid: number };
    const seen: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      seen.push(gatewayChildrenOf(second.pid).length);
      await sleep(100);
    }
    expect(Math.max(...seen)).toBe(1);
    await cli(["daemon", "stop"], { env });
  });
});
