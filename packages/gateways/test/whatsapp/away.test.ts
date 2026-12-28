/**
 * `/away on|off` in the owner's chat (plan §13, function 6): over the real kernel, which holds the mode, and through the real channel, which
 * decides who may ask. The battery is a file of the test, and no test keeps this computer awake.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { awayWordsOf } from "../../../cli/src/away/words.ts";
import { freeLock, HOME_LOCK, takeLock } from "../../../cli/src/daemon/lock.ts";
import { batteryOf, homeWithBattery } from "../../../cli/test/support/battery.ts";
import { killKernel, removeHome } from "../../../protocol/test/client/support/real-kernel.ts";
import { awayText } from "../../src/whatsapp/away-answer.ts";
import { localTimeOf } from "../../src/whatsapp/morning.ts";
import { say } from "../../src/whatsapp/words.ts";

const HOUR = 3_600_000;
const ZONE = "Europe/Athens";

let at: Awaited<ReturnType<typeof homeWithBattery>>["at"];

beforeEach(async () => {
  ({ at } = await homeWithBattery());
  await batteryOf(at, 80);
});
afterEach(async () => {
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  await removeHome(at.home);
});

const status = () => at.system.call("kernel.away_mode_status", {});
/** A message of the owner: its name, and how long ago the phone sent it. */
const message = (key: string, agoMs = 0) => ({
  key,
  said_ms: Date.now() - agoMs,
  now_ms: Date.now(),
  zone: ZONE,
});
const until = (utc: string | null) => localTimeOf(Date.parse(utc ?? ""), ZONE);

describe("/away on", () => {
  it("begins in the kernel for ten hours from the message, for the jobs that the person has made and nothing else", async () => {
    const asked = message("m1", 60_000);
    const answer = await awayText(at.system, "en", true, asked);
    const now = await status();
    expect(now).toMatchObject({ is_on: true, may_run: ["cron"], keeps_awake: true });
    expect(Date.parse(now.until_utc ?? "")).toBe(asked.said_ms + 10 * HOUR);
    expect(answer).toContain(say("away_on", "en", { until: until(now.until_utc) }));
    expect(answer).toContain(say("away_awake", "en"));
    expect(answer).toContain(say("away_no_right", "en"));
  });

  it("says whether the scheduled jobs can begin at all: they need the lasting program", async () => {
    const alone = await awayText(at.system, "en", true, message("m1"));
    expect(alone).toContain(say("away_no_program", "en"));
    expect(alone).not.toContain(say("away_may_cron", "en"));
    expect(await takeLock(at.system, HOME_LOCK, "the lasting program")).toBe(true);
    const beside = await awayText(at.system, "en", true, message("m2"));
    expect(beside).toContain(say("away_may_cron", "en"));
    expect(beside).not.toContain(say("away_no_program", "en"));
    await freeLock(at.system, HOME_LOCK, "the lasting program");
  });

  it("answers in Greek, and in both languages when the message has no letters to tell", async () => {
    const greek = await awayText(at.system, "el", true, message("m1"));
    const { until_utc } = await status();
    expect(greek).toContain(say("away_on", "el", { until: until(until_utc) }));
    const both = await awayText(at.system, "both", true, message("m2"));
    expect(both).toBe(`${greek}\n${await awayText(at.system, "en", true, message("m3"))}`);
  });

  it("calls the lasting program by the name that the terminal has for it", () => {
    for (const [language, name] of [
      ["en", "the lasting program"],
      ["el", "το συνεχές πρόγραμμα"],
    ] as const) {
      expect(awayWordsOf(language).noProgram).toContain(name);
      expect(say("away_no_program", language)).toContain(name);
    }
  });

  it("changes nothing when it is on already: a longer time and other work that the person chose at the computer stay", async () => {
    await at.owner.call("kernel.away_mode_set", {
      command_id: "away-desk",
      until_utc: new Date(Date.now() + 48 * HOUR).toISOString(),
      may_run: [],
      reason: "a journey",
    });
    const before = await status();
    const answer = await awayText(at.system, "en", true, message("m1"));
    expect(await status()).toEqual(before);
    expect(answer).toContain(say("away_on", "en", { until: until(before.until_utc) }));
    expect(answer).toContain(say("away_may_nothing", "en"));
    expect(answer).not.toContain(say("away_no_program", "en"));
  });

  it("is refused below 20 % and with a battery that cannot be read, and says which of the two it is", async () => {
    await batteryOf(at, 19);
    expect(await awayText(at.system, "en", true, message("m1"))).toBe(
      say("away_low", "en", { percent: "19" }),
    );
    await batteryOf(at, null);
    expect(await awayText(at.system, "el", true, message("m2"))).toBe(say("away_no_reading", "el"));
    expect((await status()).is_on).toBe(false);
  });

  it("does not begin for a message that lay longer than its ten hours, and says so", async () => {
    const answer = await awayText(at.system, "en", true, message("m1", 10 * HOUR + 1_000));
    expect(answer).toBe(say("away_too_old", "en"));
    expect((await status()).is_on).toBe(false);
  });

  it("the same message handled again begins no second time, also when the battery has ended the first", async () => {
    const asked = message("m1");
    await awayText(at.system, "en", true, asked);
    await batteryOf(at, 10);
    expect((await status()).ended).toBe("battery");
    await batteryOf(at, 90);
    const again = await awayText(at.system, "en", true, asked);
    expect((await status()).is_on).toBe(false);
    expect(again).toBe(say("away_ended", "en"));
    // A new message is a new wish.
    await awayText(at.system, "en", true, message("m2"));
    expect((await status()).is_on).toBe(true);
  });
});

/** The person at the computer, by the terminal or the page. */
const atTheComputer = (command_id: string, forHours: number | null) =>
  at.owner.call("kernel.away_mode_set", {
    command_id,
    until_utc: forHours === null ? null : new Date(Date.now() + forHours * HOUR).toISOString(),
  });

describe("an /away on that waited while the computer slept, and is older than the last end", () => {
  it("does not bring back what the person has ended at the computer, and says so", async () => {
    const old = message("m-old", 2 * HOUR);
    await atTheComputer("desk-on", 5);
    await atTheComputer("desk-off", null);
    const before = await status();
    expect(before).toMatchObject({ is_on: false, ended: "person" });
    expect(await awayText(at.system, "en", true, old)).toBe(say("away_ended", "en"));
    expect(await awayText(at.system, "el", true, { ...old, key: "m-old-2" })).toBe(
      say("away_ended", "el"),
    );
    expect(await status()).toEqual(before);
    // One that the owner sends after the end is a new wish.
    await awayText(at.system, "en", true, message("m-new"));
    expect((await status()).is_on).toBe(true);
  });

  it("does not bring back what the battery has ended either: more charge is no wish", async () => {
    const old = message("m-old", 2 * HOUR);
    await atTheComputer("desk-on", 5);
    await batteryOf(at, 10);
    expect((await status()).ended).toBe("battery");
    await batteryOf(at, 90);
    expect(await awayText(at.system, "en", true, old)).toBe(say("away_ended", "en"));
    expect((await status()).is_on).toBe(false);
  });

  it("counts as older only beyond a minute, because the clocks of the phone and the computer may differ", async () => {
    await atTheComputer("desk-on", 5);
    await atTheComputer("desk-off", null);
    const ended = Date.parse((await status()).ended_utc ?? "");
    const sent = (key: string, beforeTheEnd: number) => ({
      ...message(key),
      said_ms: ended - beforeTheEnd,
    });
    await awayText(at.system, "en", true, sent("m-older", 60_001));
    expect((await status()).is_on).toBe(false);
    await awayText(at.system, "en", true, sent("m-same", 60_000));
    expect((await status()).is_on).toBe(true);
  });
});

describe("/away off", () => {
  it("ends it, and says the same when it was not on", async () => {
    await awayText(at.system, "en", true, message("m1"));
    expect(await awayText(at.system, "en", false, message("m2"))).toBe(say("away_off", "en"));
    expect(await status()).toMatchObject({ is_on: false, ended: "person", keeps_awake: false });
    expect(await awayText(at.system, "el", false, message("m3"))).toBe(say("away_off", "el"));
  });

  it("an off that is handled again does not end what the person began after it", async () => {
    const off = message("m2");
    await awayText(at.system, "en", true, message("m1"));
    await awayText(at.system, "en", false, off);
    await awayText(at.system, "en", true, message("m3"));
    const answer = await awayText(at.system, "en", false, off);
    const now = await status();
    expect(now.is_on).toBe(true);
    expect(answer).toContain(say("away_on", "en", { until: until(now.until_utc) }));
  });

  it("an off that was sent before the mode began at the computer, and waited while the computer slept, does not end it", async () => {
    // The owner sent the off two hours ago. Meanwhile the person chose away mode at the computer, and it began after the message.
    const old = message("m-old", 2 * HOUR);
    await at.owner.call("kernel.away_mode_set", {
      command_id: "away-desk",
      until_utc: new Date(Date.now() + 5 * HOUR).toISOString(),
      may_run: [],
      reason: "a journey",
    });
    const before = await status();
    const answer = await awayText(at.system, "en", false, old);
    expect(await status()).toEqual(before);
    expect(answer).toContain(say("away_on", "en", { until: until(before.until_utc) }));
  });

  it("counts as sent before it only beyond a minute", async () => {
    await atTheComputer("desk-on", 5);
    const since = Date.parse((await status()).since_utc ?? "");
    const sent = (key: string, before: number) => ({ ...message(key), said_ms: since - before });
    await awayText(at.system, "en", false, sent("m-older", 60_001));
    expect((await status()).is_on).toBe(true);
    await awayText(at.system, "en", false, sent("m-same", 60_000));
    expect((await status()).is_on).toBe(false);
  });
});
