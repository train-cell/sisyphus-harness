/**
 * What the nightly work does when something is not as it should be (first Opus reading of part H): a run that a person left behind, a day of a
 * clock that was wrong, a step that never ends, a start that throws, words that do not fit into the record, and a person who begins to work in
 * the middle of a step. Real kernel in temporary homes. stands in: the engine, which cannot be made to hang or to break at a chosen time.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { killKernel } from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome, submit } from "../../runtime/test/support/kernel-run.ts";
import {
  type NightOptions,
  nextNightAt,
  nightDayOf,
  nightPass,
  nightStatus,
  runEngine,
  type Start,
} from "../src/daemon/night.ts";
import { NIGHT_HOUR, NIGHT_MINUTES } from "../src/daemon/night-settings.ts";
import { type FlagValue, OBSERVE, PROPOSE, storedFlags, WHATSAPP } from "../src/work/flags.ts";
import { batteryOf } from "./support/battery.ts";
import { removeOwnHome } from "./support/daemon-home.ts";
import { OneModel } from "./support/one-model.ts";

const CORRECTIONS = "learning.corrections";
const STEADY = { firstMs: 5 * 60_000, mostMs: 60 * 60_000, random: () => 0.5 };
const MINUTE = 60_000;
const night = (day: number, hour = 3) => new Date(2026, 11, day, hour);

let home: KernelHome;
let folder: string;
let clock: string;

beforeEach(async () => {
  // A debug kernel moves its clock by the milliseconds in this file.
  folder = mkdtempSync(join(tmpdir(), "night-limits-"));
  clock = join(folder, "clock");
  writeFileSync(clock, "0");
  process.env.HARNESS_CLOCK = clock;
  home = await kernelHome().finally(() => {
    delete process.env.HARNESS_CLOCK;
  });
  for (const flag_id of [OBSERVE, CORRECTIONS])
    await home.owner.call("flags.set", {
      flag_id,
      model_id: "*",
      value: { kind: "switch", value: true },
      default_value: { kind: "switch", value: false },
      proven_benefit: false,
    });
});

afterEach(async () => {
  home.system.close();
  home.owner.close();
  await killKernel(home.kernel);
  removeOwnHome(home.home);
  rmSync(folder, { recursive: true, force: true });
});

/** The last step reads what the engine says: here that there is nothing to try. */
const fine = { code: 0, out: '{"code":"no_case"}', err: "" };
const pass = (now: Date, start: Start, more: Partial<NightOptions> = {}) =>
  nightPass(home.home, {
    signal: new AbortController().signal,
    now: () => now,
    say: () => undefined,
    rule: STEADY,
    start,
    ...more,
  });
/** An engine that only says what it was asked for. */
const heard =
  (words: string[]): Start =>
  async (asked) => {
    words.push(asked[0] ?? "");
    return fine;
  };
const recordOf = async (step: string): Promise<{ s?: string; k?: number; l?: string }> => {
  const rows = await storedFlags(home.system);
  const value = rows.find(({ flag_id }) => flag_id === `daemon.night.${step}`)?.value;
  return value?.kind === "text" ? JSON.parse(value.value) : {};
};
/** A step that ends only when it is told to, as an engine does that hangs or has long work. */
const until =
  (told: string[], begun: () => unknown = () => undefined): Start =>
  async (words, signal) => {
    told.push(words[0] ?? "");
    await begun();
    if (!signal.aborted)
      await new Promise((done) => signal.addEventListener("abort", done, { once: true }));
    return { code: 130, out: "", err: "stopped\n" };
  };

describe("the nightly work and the runs of a person", () => {
  it("a run whose program is gone since an hour keeps no night away, and one that works does", async () => {
    writeFileSync(clock, String(-60 * MINUTE));
    await submit(home.system, "run-left");
    writeFileSync(clock, "0");
    const words: string[] = [];
    expect(await pass(night(27), heard(words))).toBe("done");
    expect(words).toEqual(["observe", "learned"]);

    await submit(home.system, "run-new");
    expect(await pass(night(28), heard(words))).toBe("not_idle");
  });

  it("stops the step when a person begins to work, counts no try, and goes on when they have ended", async () => {
    const told: string[] = [];
    const begun = () => submit(home.system, "run-of-a-person");
    expect(await pass(night(27), until(told, begun), { watchMs: 20 })).toBe("not_idle");
    expect(told).toEqual(["observe"]);
    expect(await recordOf("observe")).toEqual({});
    await home.system.call("run.cancel", { run_id: "run-of-a-person", reason: "the test" });
    const words: string[] = [];
    expect(await pass(night(27, 4), heard(words))).toBe("done");
    expect(words).toEqual(["observe", "learned"]);
  });
});

describe("the nightly work and a clock that was wrong", () => {
  it("a night of a far day is not believed, and a clock set back over the hour makes no second night", async () => {
    const words: string[] = [];
    // The battery of the clock was empty: for a while this computer believed that it is 2031.
    expect(await pass(new Date(2031, 5, 1, 4), heard(words))).toBe("done");
    words.length = 0;
    expect((await nightStatus(home.system, night(27, 4))).done_today).toBe(false);
    expect(await pass(night(27, 4), heard(words))).toBe("done");
    expect(words).toEqual(["observe", "learned"]);
    // Back over the hour, or in a zone to the west: still the night that is over.
    expect(await pass(night(27, 2), heard(words))).toBe("already_done");
    expect(await pass(night(26, 12), heard(words))).toBe("already_done");
    expect(words).toHaveLength(2);
  });

  it("the days of a change of the clocks have one night each, also when the hour does not exist", () => {
    const before = process.env.TZ;
    process.env.TZ = "Europe/Athens";
    try {
      // 03:00 becomes 04:00 on 29 March 2026, and 04:00 becomes 03:00 on 25 October.
      for (const [first, last] of [
        ["2026-03-28T12:00:00Z", "2026-03-31T12:00:00Z"],
        ["2026-10-24T12:00:00Z", "2026-10-27T12:00:00Z"],
      ] as const) {
        const days: string[] = [];
        for (let at = Date.parse(first); at < Date.parse(last); at += 5 * MINUTE) {
          const day = nightDayOf(new Date(at), 3);
          if (days.at(-1) !== day) days.push(day);
          const next = nextNightAt(new Date(at), 3).getTime();
          expect(next).toBeGreaterThan(at);
          expect(next - at).toBeLessThanOrEqual(25 * 60 * MINUTE);
        }
        expect(days).toEqual([...new Set(days)].sort());
        expect(days).toHaveLength(4);
      }
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });
});

describe("the time that one night may work", () => {
  /** An engine whose `observe` never ends by itself, and whose other steps end at once. */
  const hangs = (told: string[]): Start => {
    const [never, atOnce] = [until(told), heard(told)];
    return (words, signal) => (words[0] === "observe" ? never : atOnce)(words, signal);
  };

  it("a step that never ends is stopped after its share, which is a try, and the other steps go on", async () => {
    const told: string[] = [];
    expect(await pass(night(27), hangs(told), { nightMs: 200 })).toBe("waiting");
    expect(told).toEqual(["observe", "learned"]);
    expect(await recordOf("observe")).toMatchObject({ s: "wait", k: 1 });
    expect((await recordOf("observe")).l).toContain("its share of the night");
  });

  it("is over when its steps have used it, also over several passes: the night ends, and the next one goes on with the step", async () => {
    const told: string[] = [];
    const heardLines: string[] = [];
    const say = (line: string) => heardLines.push(line);
    expect(await pass(night(27), hangs(told), { nightMs: 200, say })).toBe("waiting");
    // The second try gets all that the first one and the other step have left, and then nothing is left.
    expect(await pass(night(27, 4), hangs(told), { nightMs: 200, say })).toBe("done");
    expect(told).toEqual(["observe", "learned", "observe"]);
    expect(heardLines.at(-1)).toContain("observe goes on in the next night");
    const status = await nightStatus(home.system, night(27, 5));
    expect(status).toMatchObject({ done_today: true, failed: [], unfinished: ["observe"] });
    expect(await pass(night(27, 6), hangs(told), { nightMs: 200 })).toBe("already_done");

    const words: string[] = [];
    expect(await pass(night(28), heard(words), { nightMs: 200 })).toBe("done");
    expect(words).toEqual(["observe", "learned"]);
    expect((await nightStatus(home.system, night(28, 5))).unfinished).toEqual([]);
  });

  it("counts the time of a step that a stop has ended, so stops do not make a night longer", async () => {
    const stopping = new AbortController();
    const told: string[] = [];
    const slow = until(told, () => {
      setTimeout(() => stopping.abort(), 120);
    });
    expect(await pass(night(27), slow, { nightMs: 200, signal: stopping.signal })).toBe("stopped");
    const used = (await recordOf("used")) as { u?: number };
    expect(used.u).toBeGreaterThanOrEqual(100);
  });

  it("does not count a sleep of the computer, on which the running clock may go on", async () => {
    let slept = 0;
    const told: string[] = [];
    // stands in: the clock of a computer that sleeps for five hours in the middle of the step.
    const monotonicMs = () => performance.now() + slept;
    const slow = until(told, () => {
      slept = 5 * 60 * MINUTE;
    });
    expect(await pass(night(27), slow, { nightMs: 400, monotonicMs })).toBe("waiting");
    const used = (await recordOf("used")) as { u?: number };
    // A count of the clock would have used up the night in the first step.
    expect(told).toEqual(["observe", "learned"]);
    expect(used.u).toBeLessThan(MINUTE);
  });

  it("comes from the setting of the person: four hours when nothing is set", async () => {
    expect((await nightStatus(home.system, night(27))).minutes).toBe(240);
    await home.owner.call("flags.set", {
      flag_id: NIGHT_MINUTES.flag_id,
      model_id: "*",
      value: { kind: "number", value: 90 },
      default_value: { kind: "number", value: 240 },
      proven_benefit: false,
    });
    expect((await nightStatus(home.system, night(27))).minutes).toBe(90);
  });
});

describe("the step that tries a change of the harness", () => {
  const propose = () =>
    home.owner.call("flags.set", {
      flag_id: PROPOSE,
      model_id: "*",
      value: { kind: "switch", value: true },
      default_value: { kind: "switch", value: false },
      proven_benefit: false,
    });
  /** Only its proof works on, until it is told to end. */
  const proves = (told: string[], begun: () => unknown = () => undefined): Start => {
    const [never, atOnce] = [until(told, begun), heard(told)];
    return (words, signal) => (words[0] === "night" ? never : atOnce)(words, signal);
  };

  it("comes last, and a proof that is longer than the night is no failed try: it goes on in the next one", async () => {
    await propose();
    for (const day of [26, 27, 28, 29]) {
      const told: string[] = [];
      expect(await pass(night(day), proves(told), { nightMs: 300 })).toBe("done");
      expect(told).toEqual(["observe", "learned", "rollout", "night"]);
      const status = await nightStatus(home.system, night(day, 5));
      expect(status).toMatchObject({ failed: [], unfinished: ["improve"] });
      expect((await recordOf("improve")).k ?? 0).toBe(0);
    }
  });

  it("waits while the battery is low, also in the middle, and the short steps come all the same", async () => {
    await propose();
    const told: string[] = [];
    const low = () => batteryOf(home, 12);
    expect(await pass(night(27), proves(told, low), { watchMs: 20 })).toBe("waiting");
    expect(told.at(-1)).toBe("night");
    // That is no try and no fault.
    expect(await recordOf("improve")).toEqual({});

    told.length = 0;
    expect(await pass(night(28), proves(told), { watchMs: 20 })).toBe("waiting");
    expect(told).toEqual(["observe", "learned", "rollout"]);
    await batteryOf(home, 90);
    const words: string[] = [];
    expect(await pass(night(28, 4), heard(words))).toBe("done");
    expect(words).toEqual(["night"]);
  });

  it("waits before it while another model than that of the owner is in the memory of the server", async () => {
    await propose();
    const server = new OneModel("chat:30b");
    try {
      mkdirSync(join(home.home, "config"), { recursive: true });
      const settings = JSON.stringify(await server.settings());
      writeFileSync(join(home.home, "config/models.json"), settings);
      const told: string[] = [];
      // stands in: the engine, which says that there is something to try. Its own look is tested with the real one (`daemon-night-improve.test.ts`).
      const ready: Start = async (asked) => {
        const isLook = asked.includes("--look");
        told.push([asked[0], ...(isLook ? ["looks"] : [])].join(" "));
        return isLook ? { ...fine, out: JSON.stringify({ code: "ready" }) } : fine;
      };
      expect(await pass(night(28), ready)).toBe("waiting");
      expect(told).toEqual(["observe", "learned", "rollout", "night looks"]);
      // Such a wait is no try, and the night goes on once the model has left the memory.
      expect(await recordOf("improve")).toEqual({});
      server.loaded = [];
      await new Promise((done) => setTimeout(done, 2_100));
      told.length = 0;
      expect(await pass(night(28, 4), ready)).toBe("done");
      expect(told).toEqual(["night looks", "night"]);
      expect(server.times("/v1/chat/completions")).toBe(0);
    } finally {
      await server.close();
    }
  });

  it("ends after a sleep in the middle of it, because the answer of the model is lost", async () => {
    await propose();
    const told: string[] = [];
    // stands in: the clock of a computer that sleeps for five hours in the middle of the step.
    let slept = 0;
    const now = () => new Date(night(27).getTime() + slept);
    const asleep = () => {
      setTimeout(() => {
        slept = 5 * 60 * MINUTE;
      }, 60);
    };
    expect(await pass(night(27), proves(told, asleep), { watchMs: 20, now })).toBe("waiting");
    expect(told.at(-1)).toBe("night");
    expect(await recordOf("improve")).toEqual({});
  });

  it("the engine that pauses it is asked again after a while, and the pruning still comes at the end", async () => {
    await propose();
    const words: string[] = [];
    // stands in: the engine at the moment when the server of its model is away.
    const paused: Start = async (asked) => {
      words.push(asked[0] ?? "");
      return asked[0] === "night"
        ? { code: 1, out: "", err: "harness_evolve: ERR_PAUSED: local/small does not answer\n" }
        : fine;
    };
    expect(await pass(night(27), paused)).toBe("waiting");
    expect(await recordOf("improve")).toMatchObject({ s: "wait", k: 0 });
    expect(await recordOf("prune")).toMatchObject({ s: "done" });
  });
});

describe("the night of which day it is", () => {
  /** The day that the engine gets, and by which it keeps to one new change in a night. */
  const nightsOf = (days: string[], code: string): Start => {
    return async (words) => {
      if (words[0] !== "night") return fine;
      days.push(words[words.indexOf("--night") + 1] ?? "");
      return code === "paused" ? { code: 1, out: "", err: "ERR_PAUSED: later\n" } : fine;
    };
  };
  const set = (flag_id: string, value: FlagValue) =>
    home.owner.call("flags.set", {
      ...{ flag_id, model_id: "*", proven_benefit: false, value },
      default_value:
        value.kind === "number" ? { kind: "number", value: 3 } : { kind: "switch", value: false },
    });

  it("is one night when it begins before midnight and goes on after it", async () => {
    await set(PROPOSE, { kind: "switch", value: true });
    await set(NIGHT_HOUR.flag_id, { kind: "number", value: 23 });
    const days: string[] = [];
    expect(await pass(new Date(2026, 11, 27, 23, 30), nightsOf(days, "paused"))).toBe("waiting");
    expect(await pass(new Date(2026, 11, 28, 0, 40), nightsOf(days, "paused"))).toBe("waiting");
    expect(await pass(new Date(2026, 11, 28, 2, 0), nightsOf(days, "done"))).toBe("done");
    // Until eleven of the next evening nothing begins again.
    expect(await pass(new Date(2026, 11, 28, 22, 59), nightsOf(days, "done"))).toBe("already_done");
    expect(new Set(days)).toEqual(new Set(["2026-12-27"]));
    expect(days).toHaveLength(3);
  });

  it("is one night when the hour comes twice in October", async () => {
    await set(PROPOSE, { kind: "switch", value: true });
    const before = process.env.TZ;
    process.env.TZ = "Europe/Athens";
    try {
      const days: string[] = [];
      // 03:30 of the summer, and an hour later 03:30 of the winter.
      expect(await pass(new Date("2026-10-25T00:30:00Z"), nightsOf(days, "paused"))).toBe(
        "waiting",
      );
      expect(await pass(new Date("2026-10-25T01:30:00Z"), nightsOf(days, "done"))).toBe("done");
      expect(await pass(new Date("2026-10-25T02:30:00Z"), nightsOf(days, "done"))).toBe(
        "already_done",
      );
      expect(days).toEqual(["2026-10-25", "2026-10-25"]);
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });
});

describe("what the person hears of it in the morning", () => {
  /** What waits in the kernel for the channel, with the time at which it goes out. */
  const messages = (): readonly (readonly [string, string])[] => {
    const ledger = new DatabaseSync(join(home.home, "state", "ledger.sqlite"), { readOnly: true });
    try {
      return ledger
        .prepare(
          "SELECT payload_json, next_retry_utc FROM durable_outbox WHERE idempotency_key LIKE 'night_summary-%'",
        )
        .all()
        .map((row) => [
          (JSON.parse(String(row.payload_json)) as { text: string }).text,
          String(row.next_retry_utc),
        ]);
    } finally {
      ledger.close();
    }
  };
  /** stands in: the engine, by the record that it writes (`python/harness_evolve/night/book.py`), because a real trial takes hours. */
  const wrote = (code: string, steps: readonly object[]): Start => {
    return async (words) => {
      const day = words[words.indexOf("--night") + 1];
      if (words[0] !== "night") return fine;
      const said = { en: `The night says ${code}.`, el: `Η νύχτα λέει ${code}.` };
      const record = {
        format: "night/1",
        night: day,
        began_utc: "",
        ended_utc: "",
        code,
        said,
        steps,
      };
      mkdirSync(join(home.home, "evals", "nights"), { recursive: true });
      writeFileSync(join(home.home, "evals", "nights", `${day}.json`), JSON.stringify(record));
      return fine;
    };
  };
  const switchOn = (flag_id: string) =>
    home.owner.call("flags.set", {
      ...{ flag_id, model_id: "*", proven_benefit: false },
      value: { kind: "switch", value: true },
      default_value: { kind: "switch", value: false },
    });
  const proof = { what: "prove", about: "cand-1", result: "reject" };

  it("is one line at eight, only when something was tried and the channel is on", async () => {
    await switchOn(PROPOSE);
    // Without a channel nobody is told, and the status has it all the same.
    expect(await pass(night(26), wrote("rejected", [proof]))).toBe("done");
    expect(messages()).toEqual([]);

    await switchOn(WHATSAPP.flag_id);
    expect(await pass(night(27), wrote("no_case", []))).toBe("done");
    expect(messages()).toEqual([]);
    expect(await pass(night(28), wrote("accepted", [proof]))).toBe("done");
    const [[text, at] = ["", ""], ...others] = messages();
    expect(text).toMatch(/^(?:The night says|Η νύχτα λέει) accepted\.$/);
    expect(new Date(at)).toEqual(new Date(2026, 11, 28, 8));
    expect(others).toEqual([]);
  });
});

describe("a stop of a step that works", () => {
  it("ends the real engine within a few seconds, also while it waits for a kernel that does not answer, and the next pass does the step", async () => {
    // stands in: a kernel that hangs. The real one always answers, and a stopped one does not tell when the engine has asked it.
    const deaf = mkdtempSync(join(tmpdir(), "nd-"));
    mkdirSync(join(deaf, "run"), { mode: 0o700 });
    let asked: () => void = () => undefined;
    const isAsked = new Promise<void>((done) => {
      asked = done;
    });
    const server = createServer((socket) => {
      socket.on("error", () => undefined);
      socket.once("data", asked);
    });
    await new Promise<void>((done) => server.listen(join(deaf, "run", "kernel.sock"), done));
    for (const name of ["system.token", "owner.token"]) {
      const folder = join(deaf, "run");
      writeFileSync(join(folder, name), "0".repeat(64), { mode: 0o600 });
    }
    try {
      const stopping = new AbortController();
      const answer = runEngine(deaf)(["observe"], stopping.signal);
      await isAsked;
      const from = performance.now();
      stopping.abort();
      expect((await answer).code).not.toBe(0);
      expect(performance.now() - from).toBeLessThan(5_000);
    } finally {
      server.close();
      rmSync(deaf, { recursive: true, force: true });
    }

    // The same with the kernel of this home, in the middle of a night.
    const stopping = new AbortController();
    const engine = runEngine(home.home);
    // stands in: nothing of the engine, which is the real one. The stop comes at the moment when it starts.
    const start: Start = (words, signal) => {
      stopping.abort();
      return engine(words, signal);
    };
    expect(await pass(night(27), start, { signal: stopping.signal })).toBe("stopped");
    expect(await recordOf("observe")).toEqual({});
    expect(await pass(night(27), engine)).toBe("done");
    expect(await recordOf("observe")).toMatchObject({ s: "done", k: 0 });
  });
});

describe("a step of the night that does not work as it should", () => {
  it("a start that throws is a try like any other, and it is not tried at each look", async () => {
    let asked = 0;
    // stands in: an engine whose Python is not set up.
    const start: Start = async (words) => {
      if (words[0] !== "observe") return fine;
      asked += 1;
      throw new Error("Python is not set up");
    };
    expect(await pass(night(27), start)).toBe("waiting");
    expect(await pass(night(27), start)).toBe("waiting");
    expect(asked).toBe(1);
    expect(await recordOf("observe")).toMatchObject({ s: "wait", k: 1, l: "Python is not set up" });
  });

  it("the last line of a step fits into its record, whatever the step has said", async () => {
    // Signs that become two or six in the record, and one that the cut would halve.
    for (const [day, line] of [
      [27, '"'.repeat(4_000)],
      [28, "\u0007\u001b[31m".repeat(400)],
      [29, `${"α".repeat(119)}${"🙂".repeat(50)}`],
    ] as const) {
      // stands in: an engine that ends with a line that is hard to keep.
      const start: Start = async () => ({ code: 1, out: "", err: `first\n${line}\n` });
      expect(await pass(night(day), start)).toBe("waiting");
      const record = await recordOf("observe");
      expect(record).toMatchObject({ s: "wait", k: 1 });
      expect(record.l?.isWellFormed()).toBe(true);
    }
  });
});
