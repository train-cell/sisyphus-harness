/**
 * What the lasting program does after a sleep, and in which order (plan §13, R9, R10, R12), on a clock that the test moves. It sleeps as on Linux: only
 * the date goes on, so a sleep is of the kind `clock` here. The kernel, the scheduler
 * and the jobs are the real ones. The whole program, with a real stop of its process and a real channel, is in `daemon-wake.test.ts`.
 * stands in: the channel program, which says here when it is back, because the test decides how long that takes.
 */
import { type Call, KernelLink, type Scheduler } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Lab, remind } from "../../cron/test/support/lab.ts";
import { HOUR, MINUTE } from "../../cron/test/support/steps.ts";
import { type ChannelBack, type OpenAsk, Waking, type Woken } from "../src/daemon/waking.ts";
import { missedSince, tellPerson } from "../src/daemon/waking-ports.ts";
import { wakingText } from "../src/daemon/waking-words.ts";
import { WHATSAPP } from "../src/work/flags.ts";
import { ALERTS } from "../src/work/job-wish.ts";

let lab: Lab;
let link: KernelLink;
let scheduler: Scheduler;
/** What happened, in its order. */
let steps: string[];
let kept: Woken[];
let back: (slept: number) => Promise<ChannelBack>;
let open: OpenAsk[];
let isTelling: boolean;
let onTheWay: Promise<void>;

beforeEach(async () => {
  lab = await Lab.open("2026-12-23T21:59:00Z");
  link = KernelLink.at(lab.home);
  onTheWay = Promise.resolve();
  [steps, kept, open, isTelling] = [[], [], [], true];
  // stands in: the channel program, which is back at once.
  back = async () => "reached";
  await (await lab.owner()).call("flags.set", {
    flag_id: WHATSAPP.flag_id,
    model_id: "*",
    value: { kind: "switch", value: true },
    default_value: { kind: "switch", value: false },
    proven_benefit: false,
  });
});
afterEach(async () => {
  await link.close();
  await lab.close();
});

function waking(before: Woken | null = null): Waking {
  const call: Call = link.call;
  const made = new Waking(
    {
      ...{ clock: lab.clock, intervalMs: 1_000, lateMs: MINUTE },
      onAway: () => undefined,
      channels: async (slept) => {
        steps.push(`channels ${slept / HOUR}`);
        const answer = await back(slept);
        steps.push(answer);
        return answer;
      },
      jobs: async () => {
        steps.push("jobs");
        await scheduler.lookNow();
      },
      missedSince: (since, told) => missedSince(call, since, told),
      expired: async (asks) => asks.filter((ask) => !open.includes(ask)),
      tell: async (woken) => {
        steps.push("tell");
        if (!isTelling) throw new Error("the outbox is not there");
        await onTheWay;
        const text = wakingText(woken, "el");
        return tellPerson(call, { kind: "wake_summary", about: woken.at, text });
      },
      keep: (woken) => void kept.push(woken),
      onProblem: (step, error) => steps.push(`${step}: ${String(error)}`),
    },
    before,
  );
  scheduler = lab.scheduler({
    isToldElsewhere: (channel) => {
      made.look();
      return made.isBusy && channel === ALERTS;
    },
  });
  return made;
}
const messages = () => lab.outbox().map(({ payload }) => payload);

describe("after a sleep", () => {
  it("the channel comes first, then the missed jobs by their policy, then one summary of it all", async () => {
    const skip = { policy: "skip", channel: ALERTS, does: remind("νερό") } as const;
    const skipped = await lab.job({ ...skip, name: "νερό" });
    const once = await lab.job({ ...skip, name: "δελτίο", policy: "run_once" });
    const calm = await lab.job({ ...skip, name: "αύριο", trigger: "0 12 * * *" });
    const { promise, resolve } = Promise.withResolvers<ChannelBack>();
    // stands in: the channel program, which is back when the test says so.
    back = () => promise;
    const program = waking();
    await scheduler.tick();
    program.look();
    program.remember([
      {
        approval_id: "a-1",
        run_id: null,
        summary: "να σβήσω το build;",
        expires_at_utc: "2026-12-23T23:00:00.000Z",
      },
      {
        approval_id: "a-2",
        run_id: null,
        summary: "αύριο κι αυτό",
        expires_at_utc: "2026-12-24T23:00:00.000Z",
      },
    ]);
    lab.clock.sleep(8 * HOUR);
    expect(program.look()).toMatchObject({ kind: "clock" });
    expect(program.isBusy).toBe(true);
    // As long as the channel is not back nothing of a job is decided.
    await vi.waitFor(() => expect(steps).toEqual(["channels 8"]));
    expect(await lab.history(skipped)).toEqual([]);
    expect(kept.at(-1)).toMatchObject({ is_done: false, channel: null });
    resolve("reached");
    await program.settled();
    expect(steps).toEqual(["channels 8", "reached", "jobs", "tell"]);

    expect(program.woken).toMatchObject({
      kind: "clock",
      channel: "reached",
      is_done: true,
      is_sent: true,
      expired: ["να σβήσω το build;"],
    });
    expect(program.woken?.skipped.map(({ name, combined }) => [name, combined]).sort()).toEqual([
      ["δελτίο", true],
      ["νερό", false],
    ]);
    // The reminder that runs once now is a message of its own. All that was skipped is one.
    await scheduler.settled();
    const kinds = messages().map(({ kind }) => kind);
    expect(kinds.sort()).toEqual(["cron_result", "wake_summary"]);
    const summary = messages().find(({ kind }) => kind === "wake_summary");
    expect(summary).toMatchObject({ for_owner: true });
    for (const part of ["«νερό»", "«δελτίο»", "να σβήσω το build;", "έληξαν"])
      expect(summary?.text).toContain(part);
    expect(summary?.text).not.toContain("αύριο");
    expect((await lab.rows(once)).at(-1)).toContain("succeeded");
    expect(await lab.history(calm)).toEqual([]);
  });

  it("two wakes in a row are one recovery and one summary, and a sleep with nothing missed says nothing", async () => {
    await lab.job({ name: "νερό", policy: "skip", channel: ALERTS, does: remind("νερό") });
    const gates = [Promise.withResolvers<ChannelBack>(), Promise.withResolvers<ChannelBack>()];
    let asked = 0;
    // stands in: the channel program, which is asked twice and is back when the test says so.
    back = () => gates[asked++]?.promise ?? Promise.resolve("reached");
    const program = waking();
    await scheduler.tick();
    lab.clock.sleep(3 * HOUR);
    program.look();
    await vi.waitFor(() => expect(asked).toBe(1));
    lab.clock.sleep(2 * HOUR + 10 * MINUTE);
    expect(program.look()).toMatchObject({ kind: "clock" });
    gates[0]?.resolve("not_reached");
    await vi.waitFor(() => expect(asked).toBe(2));
    gates[1]?.resolve("reached");
    await program.settled();
    expect(messages()).toHaveLength(1);
    expect(program.woken).toMatchObject({ channel: "reached", is_done: true });
    expect(steps.filter((step) => step === "tell")).toHaveLength(1);

    // The next sleep is short: no moment of a job lies in it.
    lab.clock.sleep(2 * MINUTE);
    program.look();
    await program.settled();
    expect(program.woken).toMatchObject({ is_done: true, is_sent: false, skipped: [] });
    expect(messages()).toHaveLength(1);
  });

  it("a clock that was set is a waking too, and a channel that does not come back keeps no job waiting", async () => {
    const job = await lab.job({ name: "νερό", policy: "skip", channel: ALERTS, does: remind("ν") });
    // stands in: a channel program that has ended.
    back = async () => {
      throw new Error("the channel program is gone");
    };
    const program = waking();
    await scheduler.tick();
    lab.clock.set("2026-12-24T05:30:00Z");
    expect(program.look()).toMatchObject({ kind: "clock" });
    await program.settled();
    expect(await lab.rows(job)).toEqual([expect.stringContaining("skipped_missed")]);
    expect(program.woken).toMatchObject({ kind: "clock", channel: "not_reached", is_sent: true });
  });
});

describe("the summary", () => {
  it("leaves out a job that is in its quiet hours: it decides when they end, and says it itself, once", async () => {
    const job = await lab.job({
      ...{ name: "νερό", policy: "skip", channel: ALERTS, does: remind("νερό") },
      quiet: { start_local: "04:30", end_local: "08:00" },
    });
    const program = waking();
    await scheduler.tick();
    lab.clock.sleep(7 * HOUR);
    program.look();
    await program.settled();
    expect(program.woken).toMatchObject({ is_done: true, is_sent: false, skipped: [] });
    expect(messages()).toEqual([]);
    expect(await lab.rows(job)).toEqual([]);

    lab.clock.sleep(4 * HOUR);
    program.look();
    await program.settled();
    expect(await lab.rows(job)).toContainEqual(expect.stringContaining("skipped_missed"));
    expect(messages()).toHaveLength(1);
  });

  it("that could not be left is told by the next program, once, and one that was told is not told again", async () => {
    await lab.job({ name: "νερό", policy: "skip", channel: ALERTS, does: remind("νερό") });
    isTelling = false;
    const program = waking();
    await scheduler.tick();
    lab.clock.sleep(5 * HOUR);
    program.look();
    await program.settled();
    expect(program.woken).toMatchObject({ is_done: false });
    expect(messages()).toEqual([]);

    isTelling = true;
    const left = JSON.parse(JSON.stringify(program.woken)) as Woken;
    const next = waking(left);
    // Its words are ready, so nothing waits for it.
    expect(next.isBusy).toBe(false);
    next.look();
    await vi.waitFor(() => expect(next.woken?.is_done).toBe(true));
    expect(next.woken).toMatchObject({ is_done: true, is_sent: true, at: left.at });
    expect(messages()).toHaveLength(1);
    // The message went out, and the program was killed before it wrote that down.
    const again = waking(left);
    again.look();
    await vi.waitFor(() => expect(again.woken?.is_done).toBe(true));
    expect(messages()).toHaveLength(1);
    // What is done is not begun again.
    expect(waking(next.woken).isBusy).toBe(false);
  });

  it("that could not be left is said again by the same program a minute later, once, and no job waits for it", async () => {
    await lab.job({ name: "νερό", policy: "skip", channel: ALERTS, does: remind("νερό") });
    isTelling = false;
    const program = waking();
    await scheduler.tick();
    lab.clock.sleep(5 * HOUR);
    program.look();
    await program.settled();
    isTelling = true;
    program.look();
    expect(steps.filter((step) => step === "tell")).toHaveLength(1);
    lab.clock.advance(MINUTE);
    program.look();
    expect(program.isBusy).toBe(false);
    await vi.waitFor(() => expect(program.woken).toMatchObject({ is_done: true, is_sent: true }));
    expect(messages().map(({ kind }) => kind)).toEqual(["wake_summary"]);
    // Nothing but the words was done again.
    expect(steps.filter((step) => step === "jobs")).toHaveLength(1);
    lab.clock.advance(MINUTE);
    program.look();
    await program.stop();
    expect(messages()).toHaveLength(1);
  });

  it("that went out before the program was killed comes once, although more was missed until the next program, which says that itself", async () => {
    await lab.job({ name: "νερό", policy: "skip", channel: ALERTS, does: remind("νερό") });
    const program = waking();
    await scheduler.tick();
    lab.clock.sleep(5 * HOUR);
    program.look();
    await program.settled();
    await scheduler.stop();
    expect(messages()).toHaveLength(1);
    // The last thing that the killed program has written down.
    const left = JSON.parse(JSON.stringify(kept.findLast(({ is_done }) => !is_done))) as Woken;
    lab.clock.sleep(3 * HOUR);
    const next = waking(left);
    next.look();
    await next.settled();
    await vi.waitFor(() => expect(next.woken).toMatchObject({ is_done: true, is_sent: true }));
    await scheduler.tick();
    expect(messages().map(({ kind }) => kind)).toEqual(["wake_summary", "cron_skipped"]);
    expect(messages()[0]?.text).toContain("«νερό»: 5 φορές");
    expect(messages()[1]?.text).toContain("3");
  });

  it("that could not be left before the next sleep is said together with what that one missed", async () => {
    await lab.job({ name: "νερό", policy: "skip", channel: ALERTS, does: remind("νερό") });
    isTelling = false;
    const program = waking();
    await scheduler.tick();
    program.look();
    program.remember([
      {
        ...{ approval_id: "a-1", run_id: null, summary: "να σβήσω το build;" },
        expires_at_utc: "2026-12-23T23:00:00.000Z",
      },
    ]);
    lab.clock.sleep(5 * HOUR);
    program.look();
    await program.settled();
    isTelling = true;
    lab.clock.sleep(3 * HOUR);
    program.look();
    await program.settled();
    expect(messages()).toHaveLength(1);
    expect(messages()[0]?.text).toContain("«νερό»: 8 φορές");
    expect(messages()[0]?.text).toContain("να σβήσω το build;");
  });

  it("goes to nobody while no channel is on, and stands in the status", async () => {
    await (await lab.owner()).call("flags.set", {
      flag_id: WHATSAPP.flag_id,
      model_id: "*",
      value: { kind: "switch", value: false },
      default_value: { kind: "switch", value: false },
      proven_benefit: false,
    });
    await lab.job({ name: "νερό", policy: "skip", channel: ALERTS, does: remind("νερό") });
    // stands in: the keeper of a channel that is switched off.
    back = async () => "off";
    const program = waking();
    await scheduler.tick();
    lab.clock.sleep(5 * HOUR);
    program.look();
    await program.settled();
    expect(messages()).toEqual([]);
    expect(program.woken).toMatchObject({ is_done: true, is_sent: false, channel: "off" });
    const english = wakingText(program.woken as Woken, "en");
    expect(english).toContain("Skipped:");
    expect(english).toContain('"νερό": 5 times');
  });

  it("a second sleep while the words are on their way is a waking of its own, and nothing of it is lost", async () => {
    await lab.job({ name: "νερό", policy: "skip", channel: ALERTS, does: remind("νερό") });
    const { promise, resolve } = Promise.withResolvers<void>();
    onTheWay = promise;
    const program = waking();
    await scheduler.tick();
    lab.clock.sleep(5 * HOUR);
    program.look();
    await vi.waitFor(() => expect(steps.at(-1)).toBe("tell"));
    lab.clock.sleep(3 * HOUR);
    expect(program.look()).toMatchObject({ kind: "clock" });
    onTheWay = Promise.resolve();
    resolve();
    await program.settled();
    expect(steps.filter((step) => step.startsWith("channels"))).toEqual([
      "channels 5",
      "channels 3",
    ]);
    expect(messages().map(({ kind }) => kind)).toEqual(["wake_summary", "wake_summary"]);
    expect(messages()[0]?.text).toContain("«νερό»: 5 φορές");
    expect(messages()[1]?.text).toContain("«νερό»: 3 φορές");
  });

  it("a program that is stopped at the moment of the waking asks no channel", async () => {
    const program = waking();
    lab.clock.sleep(5 * HOUR);
    program.look();
    await program.stop();
    expect(steps).toEqual([]);
    expect(program.woken).toMatchObject({ is_done: false });
  });

  it("a stopped program begins nothing more, and leaves the rest to the next one", async () => {
    const { promise, resolve } = Promise.withResolvers<ChannelBack>();
    // stands in: the channel program, which is back when the test says so.
    back = () => promise;
    const program = waking();
    await scheduler.tick();
    lab.clock.sleep(5 * HOUR);
    program.look();
    await vi.waitFor(() => expect(steps).toEqual(["channels 5"]));
    const stopped = program.stop();
    resolve("not_reached");
    await stopped;
    expect(steps).toEqual(["channels 5", "not_reached"]);
    expect(program.woken).toMatchObject({ is_done: false });
    lab.clock.sleep(HOUR);
    program.look();
    expect(program.isBusy).toBe(false);
  });
});
