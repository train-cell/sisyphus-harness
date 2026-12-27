/**
 * The nightly work of the lasting program (plan M6.5 point 3). Once a night, at the hour the person has set (03:00 local when nothing is set),
 * and when no run of the harness is at work, the engine's commands whose switches are on run one after the other, each as a process of its
 * own, and the state of each step is kept by the kernel. Real kernel, real engine (`python -m harness_evolve`) in temporary homes. The count
 * of the processes that start is taken by a wrapper around the start. Where a test needs an engine that fails on demand, a stand-in replaces
 * the start: a real engine cannot be made to fail at a chosen time.
 * stands in: an engine that always fails (a broken install), in the test of the tries only; the real engine runs everywhere else.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { KernelClient } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kernelBinary, killKernel } from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome, submit } from "../../runtime/test/support/kernel-run.ts";
import {
  nextNightAt,
  nightDayOf,
  nightPass,
  nightStatus,
  runEngine,
  type Start,
} from "../src/daemon/night.ts";
import { NIGHT_HOUR } from "../src/daemon/night-settings.ts";
import { OBSERVE, storedFlags } from "../src/work/flags.ts";
import { programEnded, removeOwnHome } from "./support/daemon-home.ts";

let at: KernelHome;
const CORRECTIONS = "learning.corrections";
/** The pauses as they are, without the random part: 0.5 is none. */
const STEADY = { firstMs: 5 * 60_000, mostMs: 60 * 60_000, random: () => 0.5 };

/** Switches a flag on for every model, as `flags set FLAG on` does, on the owner's connection. */
const switchOn = (client: KernelClient, flag_id: string) =>
  client.call("flags.set", {
    flag_id,
    model_id: "*",
    value: { kind: "switch", value: true },
    default_value: { kind: "switch", value: false },
    proven_benefit: false,
  });

/** A local time on 27 December 2026, the night of the 27th (03:00) to the 28th (02:59). */
const at27 = (hour: number, minute = 0) => new Date(2026, 11, 27, hour, minute);

/** The engine's commands that started, in order, from the wrapped start. */
function counted(home: KernelHome, calls: string[]): Start {
  return async (words, signal) => {
    calls.push(words[0] ?? "");
    return runEngine(home.home)(words, signal);
  };
}

/** A stand-in for the engine that always fails, as a broken install would. */
function broken(calls: Array<{ step: string; at: Date }>, clock: { now: Date }): Start {
  return async (words) => {
    calls.push({ step: words[0] ?? "", at: clock.now });
    return { code: 1, out: "", err: "boom: the engine stopped\n" };
  };
}

const passAt = (home: KernelHome, time: Date, start: Start, rule?: typeof STEADY) =>
  nightPass(home.home, {
    signal: new AbortController().signal,
    start,
    say: () => undefined,
    now: () => time,
    ...(rule === undefined ? {} : { rule }),
  });

const minutesFrom = (from: Date) => (time: Date) =>
  Math.round((time.getTime() - from.getTime()) / 60_000);

const closeHome = async (home: KernelHome) => {
  home.system.close();
  home.owner.close();
  await programEnded(home.home);
  removeOwnHome(home.home);
};

beforeAll(async () => {
  process.env.HARNESS_KERNEL_BIN = kernelBinary();
  at = await kernelHome();
});

afterAll(async () => {
  at.system.close();
  at.owner.close();
  await programEnded(at.home);
  await killKernel(at.kernel);
  removeOwnHome(at.home);
});

describe("the nightly work of the lasting program", () => {
  it("starts nothing while no switch of the engine is on", async () => {
    const calls: string[] = [];
    expect(
      await nightPass(at.home, {
        signal: new AbortController().signal,
        start: counted(at, calls),
        say: () => undefined,
      }),
    ).toBe("nothing_on");
    expect(calls).toEqual([]);
  });

  it("does one pass in a local day when the observation is on, and no second one that day", async () => {
    await switchOn(at.owner, OBSERVE);
    const calls: string[] = [];
    expect(
      await nightPass(at.home, {
        signal: new AbortController().signal,
        start: counted(at, calls),
        say: () => undefined,
      }),
    ).toBe("done");
    expect(calls).toEqual(["observe"]);
    const again: string[] = [];
    expect(
      await nightPass(at.home, {
        signal: new AbortController().signal,
        start: counted(at, again),
        say: () => undefined,
      }),
    ).toBe("already_done");
    expect(again).toEqual([]);
  });

  it("goes on at the step that was not done when a pass was stopped in the middle", async () => {
    // A new home for this test only: the day of the first test is done already.
    const other = await kernelHome();
    try {
      await switchOn(other.owner, OBSERVE);
      await switchOn(other.owner, CORRECTIONS);
      const first: string[] = [];
      const stop = new AbortController();
      const stopped = await nightPass(other.home, {
        signal: stop.signal,
        start: async (words, signal) => {
          first.push(words[0] ?? "");
          const answer = await runEngine(other.home)(words, signal);
          stop.abort();
          return answer;
        },
        say: () => undefined,
      });
      expect(stopped).toBe("stopped");
      expect(first).toEqual(["observe"]);
      const next: string[] = [];
      expect(
        await nightPass(other.home, {
          signal: new AbortController().signal,
          start: counted(other, next),
          say: () => undefined,
        }),
      ).toBe("done");
      expect(next).toEqual(["learned"]);
    } finally {
      await closeHome(other);
    }
  });

  it("does it once when two programs of the night run at the same time", async () => {
    const third = await kernelHome();
    try {
      await switchOn(third.owner, OBSERVE);
      const calls: string[] = [];
      const pass = () =>
        nightPass(third.home, {
          signal: new AbortController().signal,
          start: counted(third, calls),
          say: () => undefined,
        });
      const both = await Promise.all([pass(), pass()]);
      expect(both.sort()).toEqual(["done", "held"]);
      expect(calls).toEqual(["observe"]);
    } finally {
      await closeHome(third);
    }
  });

  it("tries a step that fails three times in a night, with growing pauses, and the other steps go on", async () => {
    const home = await kernelHome();
    try {
      await switchOn(home.owner, OBSERVE);
      await switchOn(home.owner, CORRECTIONS);
      const clock = { now: at27(3) };
      const calls: Array<{ step: string; at: Date }> = [];
      const start = broken(calls, clock);
      // Looks every five minutes from 03:00 to 15:00, on a clock that moves with them.
      for (let t = 0; t <= 12 * 60; t += 5) {
        clock.now = new Date(at27(3).getTime() + t * 60_000);
        await passAt(home, clock.now, start, STEADY);
      }
      const minute = minutesFrom(at27(3));
      // Tried at 03:00, then after five minutes, then after ten more: three tries, and the pauses grow.
      expect(calls.filter((c) => c.step === "observe").map((c) => minute(c.at))).toEqual([
        0, 5, 15,
      ]);
      // The second step is not held up by the first one.
      expect(calls.filter((c) => c.step === "learned").map((c) => minute(c.at))).toEqual([
        0, 5, 15,
      ]);
      const status = await nightStatus(home.system, at27(15));
      expect(status.failed).toEqual(["observe", "learned"]);
      expect(status.done_today).toBe(true);
      // The night is over: no second night of the same day, and no new try after the third.
      expect(calls.length).toBe(6);
      // The next night is the next day at the hour, and the status says so.
      expect(new Date(status.next as string).getTime()).toBe(at27(3).getTime() + 24 * 3_600_000);
      // A clock set back to 02:30 is still the night of the 26th, which is over: no second night.
      const back: Array<{ step: string; at: Date }> = [];
      expect(await passAt(home, at27(2, 30), broken(back, clock), STEADY)).toBe("already_done");
      expect(back).toEqual([]);
    } finally {
      await closeHome(home);
    }
  });

  it("prunes at the end of a night even when no switch of the engine is on, and a night after the wake starts at the next look", async () => {
    const home = await kernelHome();
    try {
      const calls: string[] = [];
      expect(await passAt(home, at27(9), counted(home, calls))).toBe("nothing_on");
      expect(calls).toEqual([]);
      const rows = await storedFlags(home.system);
      const prune = rows.find((row) => row.flag_id === "daemon.night.prune");
      expect(prune?.value.kind === "text" ? prune.value.value : "").toContain('"s":"done"');
      // The computer slept at 03:00 and is awake at 09:00: the first look after that starts the night.
      await switchOn(home.owner, OBSERVE);
      const woke: string[] = [];
      expect(await passAt(home, at27(9), counted(home, woke))).toBe("done");
      expect(woke).toEqual(["observe"]);
    } finally {
      await closeHome(home);
    }
  });

  it("prunes the text of an old frame of a finished run before a night with no switch on, and keeps a frame that is new", async () => {
    // The kernel of this test reads its clock from a file (a debug build): it starts at the time of the machine, and the first
    // frame is written eight days back, after the run is submitted, so that the lease of the run stays valid.
    const folder = mkdtempSync(join(tmpdir(), "night-clock-"));
    const clock = join(folder, "clock");
    const day = 24 * 60 * 60 * 1000;
    writeFileSync(clock, "0");
    process.env.HARNESS_CLOCK = clock;
    const home = await kernelHome().finally(() => {
      delete process.env.HARNESS_CLOCK;
    });
    try {
      const { grant } = await submit(home.system, "run-prune");
      const { run_id, lease_epoch } = grant.run;
      writeFileSync(clock, String(-8 * day));
      await home.system.call("ledger.append_stream_event", {
        run_id,
        lease_epoch,
        text: "παλιό",
        command_id: "cmd-old-frame",
      });
      writeFileSync(clock, "0");
      await home.system.call("ledger.append_stream_event", {
        run_id,
        lease_epoch,
        text: "νέο",
        command_id: "cmd-new-frame",
      });
      await home.system.call("run.cancel", { run_id, reason: "the test is over" });
      // The text of each frame, as the kernel replays it; a frame that the pruning has passed reads { pruned: true }.
      const texts = async () =>
        (await home.system.call("ledger.replay_stream_events", { run_id, after_seq: 0, limit: 20 }))
          .filter((event) => event.event_type === "token_delta")
          .map((event) => (event.payload as { text?: string }).text ?? null);
      expect(await texts()).toEqual(["παλιό", "νέο"]);
      const calls: string[] = [];
      expect(await passAt(home, at27(9), counted(home, calls))).toBe("nothing_on");
      expect(calls).toEqual([]);
      expect(await texts()).toEqual([null, "νέο"]);
    } finally {
      await closeHome(home);
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("ends the pass before the next step while a run is at work, and goes on at a later look", async () => {
    const home = await kernelHome();
    try {
      await switchOn(home.owner, OBSERVE);
      await switchOn(home.owner, CORRECTIONS);
      const calls: string[] = [];
      let opened = false;
      // stands in: a run of the person that opens after the first step, submitted through the kernel as the person would; the engine itself runs for real.
      const start: Start = async (words, signal) => {
        calls.push(words[0] ?? "");
        const answer = await runEngine(home.home)(words, signal);
        if (!opened) {
          // A run of the person begins after the first step, as a person's request would.
          opened = true;
          await submit(home.system, "run-at-work");
        }
        return answer;
      };
      expect(await passAt(home, at27(3), start)).toBe("not_idle");
      expect(calls).toEqual(["observe"]);
      await home.system.call("run.cancel", { run_id: "run-at-work", reason: "user_cancelled" });
      calls.length = 0;
      expect(await passAt(home, at27(4), start)).toBe("done");
      expect(calls).toEqual(["learned"]);
    } finally {
      await closeHome(home);
    }
  });

  it("begins the night at 03:00 local, or at the hour the person has set, and names the next night", async () => {
    expect(nightDayOf(at27(2, 59), 3)).toBe("2026-12-26");
    expect(nightDayOf(at27(3), 3)).toBe("2026-12-27");
    expect(nightDayOf(at27(3, 30), 4)).toBe("2026-12-26");
    expect(nightDayOf(at27(4), 4)).toBe("2026-12-27");
    expect(nextNightAt(at27(2), 3).getTime()).toBe(at27(3).getTime());
    expect(nextNightAt(at27(15), 3).getTime()).toBe(at27(3).getTime() + 24 * 3_600_000);
    const home = await kernelHome();
    try {
      await home.owner.call("flags.set", {
        flag_id: NIGHT_HOUR.flag_id,
        model_id: "*",
        value: { kind: "number", value: 4 },
        default_value: { kind: "number", value: 3 },
        proven_benefit: false,
      });
      expect((await nightStatus(home.system, at27(15))).hour).toBe(4);
    } finally {
      await closeHome(home);
    }
  });
});
