/**
 * The channels of the lasting program (plan §13, point 4): while the WhatsApp switch is on, `daemon serve` runs the `gateway` program as its
 * child, starts it again after an exit with growing pauses, and ends it when the switch goes off or the program stops. The child is the real
 * `gateway` program, in the mock mode that the tests use, with no played transport: it ends at once, so the restarts are real.
 * Not covered here: a running channel with a played transport (the look at the pairing needs one, see the report).
 */
import { type ChildProcess, spawn } from "node:child_process";
import { openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kernelBinary, killKernel } from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import { ChannelKeeper, pauseFor } from "../src/daemon/channels.ts";
import { PROGRAM } from "../src/daemon/spawn.ts";
import { programEnded, removeOwnHome } from "./support/daemon-home.ts";
import { cli } from "./support/terminal.ts";

let at: KernelHome;
let env: Record<string, string>;
const run = (words: string[]) => cli(words, { env });

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const stateOf = (): {
  channels?: {
    whatsapp?: { running: boolean; pid: number | null; attempts: number; pause_ms: number };
  };
  last_look_at?: string;
} => {
  try {
    return JSON.parse(readFileSync(join(at.home, "daemon", "state.json"), "utf8"));
  } catch {
    // intentionally ignored: until the program has written its state there is no file to read; the test reads it again when it asks.
    return {};
  }
};

async function until(condition: () => boolean, what: string, withinMs = 30_000): Promise<void> {
  for (const deadline = Date.now() + withinMs; !condition(); ) {
    if (Date.now() > deadline) throw new Error(`still not: ${what}`);
    await sleep(50);
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // intentionally ignored: process.kill with signal 0 throws when no process has that pid, which is the answer "not alive".
    return false;
  }
};

describe("the pauses before the next start of a channel", () => {
  const steady = { firstMs: 200, mostMs: 1000, random: () => 0.5 };

  it("double from the first pause up to the most, and stay there", () => {
    const pauses = [1, 2, 3, 4, 5].map((attempt) => pauseFor(attempt, steady));
    expect(pauses).toEqual([200, 400, 800, 1000, 1000]);
  });

  it("have a part of 20 % in each direction, so that restarts do not come together", () => {
    expect(pauseFor(2, { ...steady, random: () => 0 })).toBe(320);
    expect(pauseFor(2, { ...steady, random: () => 1 })).toBe(480);
  });
});

describe("the WhatsApp channel of the lasting program", () => {
  beforeAll(async () => {
    at = await kernelHome();
    env = {
      APP_HOME: at.home,
      HARNESS_KERNEL_BIN: kernelBinary(),
      APP_GATEWAY_MODE: "mock",
    };
  });

  afterAll(async () => {
    await run(["daemon", "stop"]);
    await programEnded(at.home);
    at.system.close();
    at.owner.close();
    await killKernel(at.kernel);
    removeOwnHome(at.home);
  });

  it("keeps the gateway program while the switch is on, restarts it with growing pauses, and ends it at a stop", async () => {
    expect((await run(["flags", "set", "gateway.whatsapp", "on"])).exit).toBe(0);
    const serve: ChildProcess = spawn(
      process.execPath,
      [
        PROGRAM,
        "daemon",
        "serve",
        "--look-ms",
        "200",
        "--channel-first-ms",
        "200",
        // A program that has worked for longer than this begins again with the first pause. On a busy computer its start alone takes seconds.
        "--channel-most-ms",
        "120000",
        "--channel-steady",
        "--project",
        process.cwd(),
      ],
      { env, stdio: ["ignore", openSync(join(at.home, "serve-channel.log"), "w"), "inherit"] },
    );
    try {
      // The pauses that the program used, in the order it used them, sampled from the first exit: they double. That they stay at the most is above.
      const seen: number[] = [];
      const sampling = setInterval(() => {
        const pause = stateOf().channels?.whatsapp?.pause_ms ?? 0;
        if (pause > 0 && seen.at(-1) !== pause) seen.push(pause);
      }, 20);
      try {
        await until(
          () => (stateOf().channels?.whatsapp?.attempts ?? 0) >= 4,
          "the gateway program is started four times",
          120_000,
        );
      } finally {
        clearInterval(sampling);
      }
      expect(seen.slice(0, 3)).toEqual([200, 400, 800]);

      expect((await run(["flags", "set", "gateway.whatsapp", "off"])).exit).toBe(0);
      // The first look after that ends the program. On a busy computer it comes later than the switch says.
      const off = new Date().toISOString();
      await until(
        () => {
          const { channels, last_look_at } = stateOf();
          return (last_look_at ?? "") > off && channels?.whatsapp?.running === false;
        },
        "a look has seen that the switch is off",
        60_000,
      );
      const before = stateOf().channels?.whatsapp?.attempts ?? 0;
      await sleep(1500);
      expect(stateOf().channels?.whatsapp?.attempts ?? 0).toBe(before);

      expect((await run(["daemon", "stop"])).exit).toBe(0);
      await until(() => serve.exitCode !== null, "the daemon program has ended");
      const child = stateOf().channels?.whatsapp?.pid ?? null;
      expect(child === null || !alive(child)).toBe(true);
    } finally {
      if (serve.exitCode === null) serve.kill("SIGKILL");
    }
  }, 240_000);
});

describe("a channel whose program cannot start (coordinator item 1)", () => {
  it("is counted as an end with a pause, and the keeper goes on: no crash of the program", async () => {
    const keeper = new ChannelKeeper({
      isOn: async () => true,
      start: () => spawn("/nonexistent/harness-gateway-program", []),
      rule: { firstMs: 200, mostMs: 1000, random: () => 0.5 },
      longRunMs: 1000,
      now: () => 1_000,
    });
    await keeper.look();
    await new Promise((done) => setTimeout(done, 150));
    expect(keeper.state()).toMatchObject({ running: false, attempts: 1, pause_ms: 200 });
    expect(keeper.state().next_at).not.toBeNull();
  });
});

describe("a program that ends right after the computer woke up", () => {
  it.each(["wake", "look"] as const)(
    "starts no channel any more, although a %s has begun before",
    async (asked) => {
      const { promise, resolve } = Promise.withResolvers<boolean>();
      const children: ChildProcess[] = [];
      const keeper = new ChannelKeeper({
        // stands in: a kernel that takes a moment for its answer, in which the stop comes.
        isOn: () => promise,
        start: () => {
          // It waits for the end of its input, as a channel does.
          const child = spawn(process.execPath, ["-e", "process.stdin.resume()"], {
            stdio: ["pipe", "ignore", "ignore", "ipc"],
          });
          children.push(child);
          return child;
        },
        rule: { firstMs: 200, mostMs: 1000, random: () => 0.5 },
        longRunMs: 1000,
      });
      try {
        const begun = asked === "wake" ? keeper.wake(60_000, 500) : keeper.look();
        const closed = keeper.close();
        resolve(true);
        await closed;
        expect(await begun).toBe(asked === "wake" ? "not_reached" : undefined);
        expect(children).toHaveLength(0);
        expect(keeper.state()).toMatchObject({ running: false, pid: null });
      } finally {
        for (const child of children) child.kill("SIGKILL");
      }
    },
  );
});
