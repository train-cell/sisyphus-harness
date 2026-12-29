/** `run --wait-for-limit`: a run waits for the end of a limit only when a person has said so, and everybody sees until when. */
import { stripVTControlCharacters } from "node:util";
import { BRAND } from "@harness/protocol";
import type { LimitWait } from "@harness/runtime";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { readArguments } from "../src/arguments.ts";
import { run } from "../src/commands/run.ts";
import { LimitWaits, limitWaitIn, withLimitWait } from "../src/work/limit-wait.ts";
import { startProgram } from "./support/cut-off.ts";
import { receiptOf } from "./support/taken.ts";
import { twoModels } from "./support/two-models.ts";
import { Workshop } from "./support/workshop.ts";

const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 28, 12);
const wait = (hours: number, more: Partial<LimitWait> = {}): LimitWait => ({
  ...{ reason: "provider_rate_limit", said: null, fits: true },
  ...{ untilMs: START + hours * HOUR, waitMs: hours * HOUR, ...more },
});

describe("--wait-for-limit", () => {
  const hoursIn = (...words: string[]) => {
    const given = readArguments(run, words);
    const ms = limitWaitIn(given);
    return [ms === undefined ? null : ms / HOUR, given.places.join(" ")];
  };

  it("takes a number of hours or none, and never a word of the goal", () => {
    expect(hoursIn("Κάνε κάτι")).toEqual([null, "Κάνε κάτι"]);
    expect(hoursIn("--wait-for-limit", "3", "Κάνε κάτι")).toEqual([3, "Κάνε κάτι"]);
    expect(hoursIn("--wait-for-limit=12", "Κάνε κάτι")).toEqual([12, "Κάνε κάτι"]);
    expect(hoursIn("--wait-for-limit", "Κάνε κάτι")).toEqual([6, "Κάνε κάτι"]);
    expect(hoursIn("Κάνε κάτι", "--wait-for-limit")).toEqual([6, "Κάνε κάτι"]);
    expect(hoursIn("--wait-for-limit", "--mode", "ask", "τι;")).toEqual([6, "τι;"]);
    expect(hoursIn("--wait-for-limit", "3 αρχεία λείπουν")).toEqual([6, "3 αρχεία λείπουν"]);
    // Behind -- everything is the goal.
    expect(hoursIn("--", "--wait-for-limit")).toEqual([null, "--wait-for-limit"]);
  });

  it.each(["0", "721", "=half"])("refuses %s", (word) => {
    const words = word.startsWith("=") ? [`--wait-for-limit${word}`] : ["--wait-for-limit", word];
    expect(() => hoursIn(...words, "x")).toThrow("--wait-for-limit");
  });

  it("gives the run its time and the wait, once, and nothing to a time that the person has named", () => {
    const usual = { max_wall_ms: HOUR, max_turns: 5 };
    const waits = { waitMs: 6 * HOUR, usual, isNamed: false };
    const first = withLimitWait(usual, waits);
    expect(first).toEqual({ max_wall_ms: 7 * HOUR, max_turns: 5 });
    expect(withLimitWait(first, waits)).toEqual(first);
    expect(withLimitWait(usual, { ...waits, isNamed: true })).toEqual(usual);
    expect(withLimitWait(usual, { ...waits, waitMs: undefined })).toEqual(usual);
    expect(withLimitWait(usual, { ...waits, waitMs: 720 * HOUR }).max_wall_ms).toBe(720 * HOUR);
  });
});

describe("who may wait", () => {
  const notes: string[] = [];
  const nobody = { note: (one: string) => void notes.push(one), ask: null };
  afterEach(() => void notes.splice(0));

  it("a run whose person has allowed it, all in all as long as they said", async () => {
    const waits = new LimitWaits(5 * HOUR);
    expect(await waits.may(wait(3), nobody)).toBe(true);
    // Another agent of the task waits for the same limit at the same time.
    expect(await waits.may(wait(3), nobody)).toBe(true);
    expect(notes).toEqual([]);
    const later = { untilMs: START + 7 * HOUR, waitMs: 3 * HOUR };
    expect(await waits.may(wait(0, later), nobody)).toBe(false);
    expect(notes.join()).toContain("has waited as long as you have allowed");
    expect(await waits.may(wait(0, { ...later, untilMs: START + 5 * HOUR }), nobody)).toBe(true);
  });

  it("nobody else: the run says until when, and how it goes on", async () => {
    expect(await new LimitWaits(undefined).may(wait(3), nobody)).toBe(false);
    expect(notes.join()).toMatch(
      /the provider takes nothing more until \d{4}-\d\d-\d\d \d\d:\d\d \(3 h 0 min\)/,
    );
    expect(notes.join()).toContain(`${BRAND.command} run --continue`);
    expect(notes.join()).toContain("--wait-for-limit HOURS");
  });

  it("a person at the terminal is asked, and not about a wait that the time of the run has no room for", async () => {
    const asked: string[] = [];
    const says = (yes: boolean) => async (what: string, why: string) => {
      asked.push(`${what} | ${why}`);
      return yes;
    };
    const waits = new LimitWaits(undefined);
    expect(await waits.may(wait(3), { ...nobody, ask: says(true) })).toBe(true);
    // A later limit is another wait.
    expect(await waits.may(wait(4), { ...nobody, ask: says(false) })).toBe(false);
    expect(asked).toHaveLength(2);
    expect(asked[0]).toContain("with the same model and the same budget");
    const greek = { ...nobody, language: "el" as const, ask: says(true) };
    expect(await waits.may(wait(3, { fits: false }), greek)).toBe(false);
    expect(asked).toHaveLength(2);
    expect(notes.join()).toContain("δεν επιτρέπεται να κρατήσει τόσο");
  });
});

it("one limit is one question, however many agents of the task wait for it and whatever the answer is", async () => {
  for (const yes of [true, false]) {
    let asked = 0;
    const ask = async () => {
      asked += 1;
      await new Promise((done) => setTimeout(done, 20));
      return yes;
    };
    const waits = new LimitWaits(undefined);
    const person = { note: () => undefined, ask };
    const said = await Promise.all([3, 3, 3].map((hours) => waits.may(wait(hours), person)));
    expect([asked, said]).toEqual([1, [yes, yes, yes]]);
  }
});

it("a no is for the one limit: a later one is another question", async () => {
  const answers = [false, true];
  const person = { note: () => undefined, ask: async () => answers.shift() ?? false };
  const waits = new LimitWaits(undefined);
  expect(await waits.may(wait(3), person)).toBe(false);
  expect(await waits.may(wait(4), person)).toBe(true);
  expect(answers).toEqual([]);
});

describe("a run at a provider with a limit", () => {
  let shop: Workshop;
  beforeAll(async () => {
    shop = await Workshop.open();
  });
  afterEach(closeReplays);
  afterAll(() => shop.close());
  const limited = { chunks: [], finish: { error: { status: 429, retry_after_ms: 600_000 } } };
  const scene = () => shop.scene([limited, says(text("Έτοιμο"))]);
  const words = ["run", "-m", "ask", "Τι κάνει;"];
  /** The run that waits now, as another terminal reads it. */
  const waiting = async () => {
    const { system } = shop.at;
    const { runs } = await system.call("run.list", { open: true, limit: 1 });
    const run_id = runs[0]?.run_id;
    if (run_id === undefined) return null;
    const { events } = await system.call("run.events", { run_id, after_seq: 0 });
    const found = events.filter(({ payload }) => (payload as { until?: string }).until);
    const [first] = found;
    return first === undefined ? null : { run_id, payload: first.payload, times: found.length };
  };
  /** Until the run that began after this moment waits for the end of its limit. */
  const waits = async (times = 1) => {
    await expect.poll(async () => (await waiting())?.times, { timeout: 60_000 }).toBe(times);
    return (await waiting())?.run_id ?? "";
  };

  it("ends as before without the option, and says until when the limit holds", async () => {
    const server = await scene();
    const done = await shop.cli([...words, "--json"]);
    expect(done.exit).toBe(6);
    expect(done.json()).toMatchObject({ state_reason: "provider_rate_limit" });
    expect(done.err.replace(/\s+/g, " ")).toMatch(/takes nothing more until .* \(10 min 0 s\)/);
    expect(server.player.requests).toHaveLength(1);
  });

  it("waits with the option, tells it to everybody, and a cancel from another terminal ends it", async () => {
    const server = await scene();
    const going = shop.cli([...words, "--wait-for-limit", "1", "--jsonl"]);
    const run_id = await waits();
    const { payload } = (await waiting()) ?? {};
    expect(payload).toMatchObject({ phase: "retry", reason: "provider_rate_limit" });
    const { contract } = await shop.at.system.call("run.get", { run_id });
    // Its usual 45 minutes, and the hour that it may wait.
    expect(contract.caps.max_wall_ms).toBe(105 * 60_000);
    expect((await shop.cli(["cancel", run_id])).exit).toBe(0);
    const done = await going;
    expect(done.exit).toBe(130);
    expect(server.player.requests).toHaveLength(1);
  });

  it("asks a person at the terminal, and their no ends the run as before", async () => {
    const server = await scene();
    const done = await shop.cli(words, { isTerminal: true, replies: [["Allow this once?", "n"]] });
    expect(done.exit).toBe(6);
    const said = stripVTControlCharacters(done.err).replace(/\s+/g, " ");
    expect(said).toContain("go on with the same model and the same budget");
    expect(server.player.requests).toHaveLength(1);
  });

  it("waits with their yes, and Ctrl-C ends the wait at once", async () => {
    const server = await scene();
    const stop = new AbortController();
    const going = shop.cli(words, {
      ...{ isTerminal: true, interrupted: stop.signal },
      replies: [["Allow this once?", "y"]],
    });
    await waits();
    stop.abort();
    const done = await going;
    expect(done.exit).toBe(130);
    const shown = stripVTControlCharacters(done.out).replace(/\s+/g, " ");
    expect(shown).toMatch(/takes nothing more until .* \(\d+ min \d+ s\)\. The run waits\./);
    expect(server.player.requests).toHaveLength(1);
  });

  it("goes over to another allowed model as before, and asks nobody", async () => {
    const { small, large } = await twoModels(shop, [limited], [says(text("Ναι."))]);
    const done = await shop.cli([...words, "--prefer", "economy"], {
      ...{ isTerminal: true, replies: [["Allow this once?", "n"]] },
    });
    expect(done.exit, done.err).toBe(0);
    expect(done.err).not.toContain("Allow this once?");
    expect(done.err).not.toContain("--wait-for-limit");
    expect([small, large].map(({ player }) => player.requests.length)).toEqual([1, 1]);
  });

  it("keeps its model when the person has said that it waits", async () => {
    const { small, large } = await twoModels(shop, [limited], []);
    const stop = new AbortController();
    const going = shop.cli([...words, "--prefer", "economy", "--wait-for-limit", "1"], {
      interrupted: stop.signal,
    });
    await waits();
    stop.abort();
    expect((await going).exit).toBe(130);
    expect([small, large].map(({ player }) => player.requests.length)).toEqual([1, 0]);
  });

  it("waits in the background too, and cancel ends it there", async () => {
    const server = await scene();
    const given = await shop.cli([...words, "--detach", "--json", "--wait-for-limit", "1"]);
    expect(given.exit, given.err).toBe(0);
    const run_id = await waits();
    expect((await shop.cli(["cancel", run_id])).exit).toBe(0);
    await receiptOf(shop.at, run_id);
    expect(server.player.requests).toHaveLength(1);
  });

  it("is killed while it waits: resume goes on, asks again, and waits again when it may", async () => {
    const server = await shop.scene([limited, limited]);
    const { child, gone } = startProgram(shop, [...words, "--wait-for-limit", "1"]);
    const run_id = await waits();
    child.kill("SIGKILL");
    await gone;
    const stop = new AbortController();
    const going = shop.cli(["resume", run_id, "--wait-for-limit", "1"], {
      interrupted: stop.signal,
    });
    expect(await waits(2)).toBe(run_id);
    stop.abort();
    expect((await going).exit).toBe(130);
    expect(server.player.requests).toHaveLength(2);
  });
});
