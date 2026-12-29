/**
 * The alerts of cron on their way to the owner's WhatsApp (plan §13, R4, R40 to R44). The messages are cron's own: cron's `Messages` writes
 * them to the outbox with the time that its quiet hours give, and the pass here sends them on. Nothing here decides quiet hours or groups
 * messages; the tests check that the pass honors what cron wrote. Real kernel, real outbox; the clock is the simulated one of cron.
 */
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Messages, SimClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reviewPort } from "../../../cli/src/gateway/review.ts";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import type { GatewayEvent } from "../../src/core/gateway.ts";
import { enqueueReply, replyKey, waitingRows } from "../../src/core/outbox.ts";
import { parseOutbound } from "../../src/core/types.ts";
import { ALERT_TARGET, passAlerts } from "../../src/whatsapp/alerts.ts";
import { MorningBook } from "../../src/whatsapp/morning.ts";
import {
  alertsSubscription,
  subscribeAlerts,
  unsubscribeAlerts,
} from "../../src/whatsapp/subscription.ts";
import { say } from "../../src/whatsapp/words.ts";
import { openHome, type TestHome } from "../support/kernel.ts";

const DESTINATION = "15555550100";
const UNTIL = "2027-01-31T00:00:00Z";
// 12:00 in Athens, outside the quiet hours below; 01:31 in Athens, inside them.
const DAY_TIME = "2026-12-25T10:00:00Z";
const NIGHT_TIME = "2026-12-25T23:31:00Z";

let home: TestHome;
let clock: SimClock;
let events: GatewayEvent[];

beforeEach(async () => {
  home = await openHome();
  clock = new SimClock(DAY_TIME);
  events = [];
});
afterEach(async () => {
  await home.close();
});

const options = () => ({
  kernel: home.system,
  appHome: home.home,
  channel: "whatsapp",
  clock,
  note: (event: GatewayEvent) => {
    events.push(event);
  },
  ownerChat: DESTINATION,
  allows: () => true,
  reminderJobs: () => [] as string[],
});

/** One message of cron about a job, which waits to be sent. */
async function rowOf(key: string, text: string, job_id: string): Promise<void> {
  await home.system.call("ledger.outbox_enqueue", {
    target: ALERT_TARGET,
    key,
    payload: { text, job_id },
    next_retry_utc: clock.now().toISOString(),
  });
}

/** A job of cron that cannot be read: cron writes a message about it, as it does for every job with a problem. */
const job = (quiet: boolean) => ({
  job_id: "job-1",
  name: "χάπια",
  delivery_channel: ALERT_TARGET,
  timezone: "Europe/Athens",
  ...(quiet ? { quiet_hours: { start_local: "23:00", end_local: "07:00" } } : {}),
  problem: "/trigger: the time is not read",
});

/** Writes one message of cron into the outbox, at the time of the clock. */
async function cronWrites(quiet = false): Promise<void> {
  const messages = new Messages(home.system.call.bind(home.system), clock).unreadable(
    [job(quiet)],
    "2026-12-25",
  );
  for (const message of messages) await message.send();
}

/** One digest of cron about a job that cannot be read, as its own message. */
async function digest(jobId: string, name: string, quiet: boolean): Promise<void> {
  const messages = new Messages(home.system.call.bind(home.system), clock).unreadable(
    [{ ...job(quiet), job_id: jobId, name }],
    "2026-12-25",
  );
  for (const message of messages) await message.send();
}

const repliesOf = async (): Promise<Array<{ chat_id: string; parts: string[] }>> =>
  (await waitingRows(home.system, "gateway/whatsapp")).map((row) => row.payload as never);

describe("alerts", () => {
  it("an alert that cron writes reaches the subscribed destination once, as a reply under a key of its own", async () => {
    subscribeAlerts(home.home, DESTINATION, UNTIL);
    await cronWrites();
    expect(await passAlerts(options())).toEqual({ sent: 1, dropped: 0 });
    const replies = await repliesOf();
    expect(replies).toHaveLength(1);
    expect(replies[0]?.chat_id).toBe(DESTINATION);
    // The outbox worker takes the row as one of its own replies: it parses, and its key has the own marker.
    const [row] = await waitingRows(home.system, "gateway/whatsapp");
    expect(parseOutbound(row?.payload).idempotency_key.startsWith("hx-")).toBe(true);
    expect(replies[0]?.parts[0]?.startsWith(REPLY_PREFIX)).toBe(true);
    // The text is cron's own: it names the job that cannot be read.
    expect(replies[0]?.parts[0]).toContain("χάπια");
    // The alert is closed: a second pass sends nothing, and nothing is written again.
    expect(await passAlerts(options())).toEqual({ sent: 0, dropped: 0 });
    expect(await repliesOf()).toHaveLength(1);
  });

  it("a message that names what waited for the owner goes to the owner's chat, and to no other number that gets the alerts", async () => {
    const writes = (key: string) =>
      home.system.call("ledger.outbox_enqueue", {
        target: ALERT_TARGET,
        key,
        payload: { kind: "wake_summary", text: "έληξε: να σβήσω το build;", for_owner: true },
        next_retry_utc: clock.now().toISOString(),
      });
    subscribeAlerts(home.home, "15555550199", UNTIL);
    await writes("wake-1");
    expect(await passAlerts(options())).toEqual({ sent: 0, dropped: 1 });
    expect(await repliesOf()).toEqual([]);
    subscribeAlerts(home.home, DESTINATION, UNTIL);
    await writes("wake-2");
    expect(await passAlerts(options())).toEqual({ sent: 1, dropped: 0 });
    expect(await repliesOf()).toMatchObject([{ chat_id: DESTINATION }]);
  });

  it("two passes that run at once write one reply, not two", async () => {
    subscribeAlerts(home.home, DESTINATION, UNTIL);
    await cronWrites();
    await Promise.all([passAlerts(options()), passAlerts(options())]);
    expect(await repliesOf()).toHaveLength(1);
    expect(await waitingRows(home.system, ALERT_TARGET)).toEqual([]);
  });

  it("related events are one message: cron groups them, and the pass sends the group once", async () => {
    subscribeAlerts(home.home, DESTINATION, UNTIL);
    const second = { ...job(false), job_id: "job-2", name: "ηλεκτρικό" };
    const messages = new Messages(home.system.call.bind(home.system), clock).unreadable(
      [job(false), second],
      "2026-12-25",
    );
    expect(messages).toHaveLength(1);
    for (const message of messages) await message.send();
    expect(await passAlerts(options())).toEqual({ sent: 1, dropped: 0 });
    const replies = await repliesOf();
    expect(replies).toHaveLength(1);
    expect(replies[0]?.parts[0]).toContain("χάπια");
    expect(replies[0]?.parts[0]).toContain("ηλεκτρικό");
  });

  it("an alert held by cron's quiet hours is neither sent nor closed until the hold ends, and is then sent", async () => {
    subscribeAlerts(home.home, DESTINATION, UNTIL);
    clock.set(NIGHT_TIME);
    await cronWrites(true);
    expect(await passAlerts(options())).toEqual({ sent: 0, dropped: 0 });
    expect(await repliesOf()).toEqual([]);
    expect(await waitingRows(home.system, ALERT_TARGET)).toHaveLength(1);
    // The hold ends at 07:00 in Athens, which is 05:00 UTC on the next day.
    clock.set("2026-12-26T05:00:01Z");
    expect(await passAlerts(options())).toEqual({ sent: 1, dropped: 0 });
    expect(await repliesOf()).toHaveLength(1);
  });

  it("without a subscription an alert is refused: it is closed, the event says why, and nothing is sent", async () => {
    await cronWrites();
    expect(await passAlerts(options())).toEqual({ sent: 0, dropped: 1 });
    expect(events).toEqual([
      expect.objectContaining({ what: "message_refused", code: "ERR_NOT_SUBSCRIBED" }),
    ]);
    expect(await repliesOf()).toEqual([]);
    expect(await waitingRows(home.system, ALERT_TARGET)).toEqual([]);
  });

  it("what the owner has asked for in the own chat comes there without a subscription, also when its record is damaged", async () => {
    mkdirSync(join(home.home, "gateways", "whatsapp"), { recursive: true, mode: 0o700 });
    MorningBook.open(home.home).setBriefing({ job_id: "job-briefing", time: "08:00" });
    const pass = () =>
      passAlerts({
        ...options(),
        reminderJobs: () => ["job-reminder"],
        briefing: async () => ["one line"],
      });
    await rowOf("reminder", "see the doctor", "job-reminder");
    await rowOf("briefing", "assistant briefing", "job-briefing");
    await rowOf("alert", "the nightly job has paused", "job-1");
    expect(await pass()).toEqual({ sent: 1, dropped: 1 });
    const replies = await repliesOf();
    expect(replies.map(({ chat_id }) => chat_id)).toEqual([DESTINATION, DESTINATION]);
    const said = replies.map(({ parts }) => parts.join()).join();
    expect(said).toContain("see the doctor");
    expect(said).toContain("one line");
    expect(said).not.toContain("the nightly job has paused");
    // Nobody knows now where the alerts go. Where this one goes is known.
    subscribeAlerts(home.home, DESTINATION, UNTIL);
    writeFileSync(join(home.home, "gateways", "whatsapp", "alerts.json"), "{");
    await rowOf("reminder-2", "call mum", "job-reminder");
    await rowOf("alert-2", "an alert that waits", "job-1");
    await expect(pass()).rejects.toMatchObject({ code: "ERR_SUBSCRIPTION" });
    expect((await repliesOf()).map(({ parts }) => parts.join()).join()).toContain("call mum");
    expect(await waitingRows(home.system, ALERT_TARGET)).toHaveLength(1);
  });

  it("a briefing that a kill has left before the outbox still goes to its owner without a subscription, and once", async () => {
    mkdirSync(join(home.home, "gateways", "whatsapp"), { recursive: true, mode: 0o700 });
    MorningBook.open(home.home).setBriefing({ job_id: "job-b", time: "08:00" });
    await rowOf("briefing", "assistant briefing", "job-b");
    const [row] = await waitingRows(home.system, ALERT_TARGET);
    MorningBook.open(home.home).change({
      sending: {
        ...{ day: "2026-12-25", key: "hx-morning", chat_id: DESTINATION, parts: ["words"] },
        ...{ rows: [row?.outbox_id ?? ""], digest: true, window_until_ms: 1, is_asked_for: true },
      },
    });
    const briefing = async () => ["other words"];
    expect(await passAlerts({ ...options(), briefing })).toEqual({ sent: 0, dropped: 0 });
    expect((await repliesOf()).map(({ parts }) => parts)).toEqual([["words"]]);
    expect(await waitingRows(home.system, ALERT_TARGET)).toEqual([]);
  });

  it("after the end of the subscription nothing is sent", async () => {
    subscribeAlerts(home.home, DESTINATION, "2026-12-25T09:00:00Z");
    await cronWrites();
    expect(await passAlerts(options())).toEqual({ sent: 0, dropped: 1 });
    expect(events).toEqual([
      expect.objectContaining({ what: "message_refused", code: "ERR_SUBSCRIPTION_ENDED" }),
    ]);
    expect(await repliesOf()).toEqual([]);
  });

  it("taking the subscription back stops the alerts at once", async () => {
    subscribeAlerts(home.home, DESTINATION, UNTIL);
    unsubscribeAlerts(home.home);
    await cronWrites();
    expect(await passAlerts(options())).toEqual({ sent: 0, dropped: 1 });
    expect(events).toEqual([
      expect.objectContaining({ what: "message_refused", code: "ERR_NOT_SUBSCRIBED" }),
    ]);
    expect(await repliesOf()).toEqual([]);
  });

  it("the destination has to be a WhatsApp ID, and a refused subscription is not kept", () => {
    let code = "accepted";
    try {
      subscribeAlerts(home.home, "not a number", UNTIL);
    } catch (error) {
      code = (error as { code: string }).code;
    }
    expect(code).toBe("ERR_SUBSCRIPTION");
    expect(alertsSubscription(home.home)).toBeUndefined();
  });

  it("an urgent alert is sent at once, even in the quiet hours: a paused job says how to go on", async () => {
    subscribeAlerts(home.home, DESTINATION, UNTIL);
    clock.set(NIGHT_TIME);
    // cron writes the message of a job that it has paused after five failures in a row (its scheduler's own test shows the pause).
    const paused = { ...job(true), consecutive_failures: 5 } as unknown as Parameters<
      Messages["paused"]
    >[0];
    await new Messages(home.system.call.bind(home.system), clock).paused(paused, {
      exec_id: "exec-1",
    } as Parameters<Messages["paused"]>[1]);
    expect(await passAlerts(options())).toEqual({ sent: 1, dropped: 0 });
    const [reply] = await repliesOf();
    expect(reply?.parts.join("\n")).toContain("πάτα «Συνέχεια»");
  });

  it("the digests that the quiet hours held are one morning briefing, sent after the hold ends, and only once", async () => {
    subscribeAlerts(home.home, DESTINATION, UNTIL);
    clock.set(NIGHT_TIME);
    await digest("job-1", "χάπια", true);
    await digest("job-2", "νερό", true);
    expect(await passAlerts(options())).toEqual({ sent: 0, dropped: 0 });
    expect(await repliesOf()).toEqual([]);
    clock.set("2026-12-26T05:00:01Z");
    expect(await passAlerts(options())).toEqual({ sent: 2, dropped: 0 });
    const replies = await repliesOf();
    expect(replies).toHaveLength(1);
    const text = replies[0]?.parts.join("\n") ?? "";
    expect(text).toContain(say("alerts_briefing", "el", { count: "2" }));
    expect(text).toContain("χάπια");
    expect(text).toContain("νερό");
    expect(await waitingRows(home.system, ALERT_TARGET)).toEqual([]);
    expect(await passAlerts(options())).toEqual({ sent: 0, dropped: 0 });
    expect(await repliesOf()).toHaveLength(1);
  });

  it("a reply that a killed pass has left is the one that counts, also when the destination has changed since", async () => {
    subscribeAlerts(home.home, DESTINATION, UNTIL);
    await digest("job-1", "χάπια", false);
    await digest("job-2", "νερό", false);
    const [first] = await waitingRows(home.system, ALERT_TARGET);
    // This is what a kill leaves between the reply and the end of its alert.
    const left = {
      channel: "whatsapp",
      chat_id: DESTINATION,
      parts: [`${REPLY_PREFIX}χάπια`],
      idempotency_key: replyKey(`alert-${first?.idempotency_key}`),
    };
    await enqueueReply(home.system, left, clock);
    subscribeAlerts(home.home, "15555550101", UNTIL);
    expect(await passAlerts(options())).toEqual({ sent: 2, dropped: 0 });
    const replies = await repliesOf();
    expect(replies.map(({ chat_id }) => chat_id)).toEqual([DESTINATION, "15555550101"]);
    expect(replies[1]?.parts[0]).toContain("νερό");
    expect(await waitingRows(home.system, ALERT_TARGET)).toEqual([]);
  });

  it("an alert that is longer than one message goes in parts that WhatsApp takes, and each has the marker", async () => {
    subscribeAlerts(home.home, DESTINATION, UNTIL);
    const text = "a word of the job ".repeat(600).trim();
    await home.system.call("ledger.outbox_enqueue", {
      target: ALERT_TARGET,
      key: "long",
      payload: { text },
      next_retry_utc: clock.now().toISOString(),
    });
    expect(await passAlerts(options())).toEqual({ sent: 1, dropped: 0 });
    const parts = (await repliesOf())[0]?.parts ?? [];
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts) {
      expect(part.startsWith(REPLY_PREFIX)).toBe(true);
      expect([...part].length).toBeLessThanOrEqual(4_000);
    }
    const said = parts.map((part) => part.slice(REPLY_PREFIX.length).trim()).join(" ");
    expect(said.split(/\s+/u)).toHaveLength(3_000);
  });

  it("a message on its way that does not say whether it has the digest is damage: the file is put beside, and the day is not lost", async () => {
    const book = MorningBook.open(home.home);
    const file = join(home.home, "gateways", "whatsapp", "morning.json");
    const whole = {
      ...{ day: "2026-12-25", key: "hx-morning", chat_id: DESTINATION, parts: ["words"], rows: [] },
      ...{ digest: true, window_until_ms: 1 },
    };
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify({ sending: whole }), { mode: 0o600 });
    expect(book.state.sending).toEqual(whole);
    const { digest: _, ...half } = whole;
    writeFileSync(file, JSON.stringify({ sending: half }), { mode: 0o600 });
    expect(book.state.sending).toBeUndefined();
    expect(readdirSync(dirname(file)).join()).toContain("morning.json.damaged-");
  });

  it("a kept briefing that does not come holds nothing back for the day: what waited for it goes after half an hour", async () => {
    subscribeAlerts(home.home, DESTINATION, UNTIL);
    MorningBook.open(home.home).setBriefing({ job_id: "job-b", time: "08:00" });
    clock.set(NIGHT_TIME);
    await cronWrites(true);
    const pass = () =>
      passAlerts({ ...options(), zone: "Europe/Athens", briefing: async () => ["one line"] });
    // 08:00 in Athens, and then twenty minutes later: the calendar still has its time.
    for (const early of ["2026-12-26T06:00:01Z", "2026-12-26T06:20:00Z"]) {
      clock.set(early);
      expect(await pass()).toEqual({ sent: 0, dropped: 0 });
    }
    clock.set("2026-12-26T06:31:00Z");
    expect(await pass()).toEqual({ sent: 1, dropped: 0 });
    expect(await pass()).toEqual({ sent: 0, dropped: 0 });
    const [reply, ...more] = await repliesOf();
    expect(more).toEqual([]);
    expect(reply?.parts[0]).toContain("χάπια");
    expect(reply?.parts[0]).not.toContain("one line");
  });

  it("a computer that slept past the time of the briefing still gives one message with everything in it", async () => {
    subscribeAlerts(home.home, DESTINATION, UNTIL);
    MorningBook.open(home.home).setBriefing({ job_id: "job-b", time: "08:00" });
    clock.set(NIGHT_TIME);
    await cronWrites(true);
    const pass = () =>
      passAlerts({ ...options(), zone: "Europe/Athens", briefing: async () => ["one line"] });
    clock.set("2026-12-26T10:00:00Z");
    expect(await pass()).toEqual({ sent: 0, dropped: 0 });
    await home.system.call("ledger.outbox_enqueue", {
      target: ALERT_TARGET,
      key: "due",
      payload: { text: "assistant briefing", job_id: "job-b" },
      next_retry_utc: clock.now().toISOString(),
    });
    expect(await pass()).toEqual({ sent: 1, dropped: 0 });
    const replies = await repliesOf();
    expect(replies).toHaveLength(1);
    expect(replies[0]?.parts[0]).toContain("one line");
    expect(replies[0]?.parts[0]).toContain("χάπια");
  });

  it("what the owner changes while the morning message is made stays changed", async () => {
    subscribeAlerts(home.home, DESTINATION, UNTIL);
    MorningBook.open(home.home).setBriefing({ job_id: "job-1", time: "12:00" });
    await home.system.call("ledger.outbox_enqueue", {
      target: ALERT_TARGET,
      key: "due",
      payload: { text: "assistant briefing", job_id: "job-1" },
      next_retry_utc: clock.now().toISOString(),
    });
    // The lines come from the kernel and the store, and that takes its time: meanwhile the owner writes "/briefing off".
    const briefing = async () => {
      const morning = MorningBook.open(home.home);
      morning.setBriefing(undefined);
      morning.noteLanguage("el");
      return ["one line"];
    };
    expect(await passAlerts({ ...options(), briefing })).toEqual({ sent: 0, dropped: 0 });
    expect((await repliesOf())[0]?.parts[0]).toContain("one line");
    const { state } = MorningBook.open(home.home);
    expect(state.briefing).toBeUndefined();
    expect(state).toMatchObject({ language: "el", done_day: "2026-12-25" });
    expect(state.sending).toBeUndefined();
  });

  it("another person's number gets the alerts and nothing that is the owner's own: the reminder, the briefing and its digest go to the owner", async () => {
    const OTHER = "15555550101";
    subscribeAlerts(home.home, OTHER, UNTIL);
    MorningBook.open(home.home).setBriefing({ job_id: "job-briefing", time: "08:00" });
    await rowOf("reminder", "see the doctor", "job-reminder");
    await rowOf("briefing", "assistant briefing", "job-briefing");
    await rowOf("alert", "the nightly job has paused", "job-1");
    const asked: string[] = [];
    const changes = reviewPort(home.system, home.home);
    const pass = () =>
      passAlerts({
        ...options(),
        reminderJobs: () => ["job-reminder"],
        briefing: async () => {
          asked.push("briefing");
          return ["what waits for the owner"];
        },
        // watches: whether the digest asks for the changes that moved; the answer is the one of the real port.
        review: {
          ...changes,
          moved: (...given) => {
            asked.push("digest");
            return changes.moved(...given);
          },
        },
      });
    expect(await pass()).toEqual({ sent: 2, dropped: 0 });
    const toChat = async (chat: string) =>
      (await repliesOf())
        .filter(({ chat_id }) => chat_id === chat)
        .map(({ parts }) => parts.join());
    expect(await toChat(OTHER)).toEqual([expect.stringContaining("the nightly job has paused")]);
    const own = await toChat(DESTINATION);
    expect(own).toHaveLength(2);
    expect(own.join()).toContain("see the doctor");
    expect(own.join()).toContain("what waits for the owner");
    expect(own.join()).not.toContain("the nightly job has paused");
    expect(asked).toEqual(["digest", "briefing"]);
    expect(events).toEqual([]);
    expect(await waitingRows(home.system, ALERT_TARGET)).toEqual([]);
  });

  it("what the night has held for another person's number goes in the morning, and does not wait for a briefing that is the owner's own", async () => {
    subscribeAlerts(home.home, "15555550101", UNTIL);
    MorningBook.open(home.home).setBriefing({ job_id: "job-b", time: "08:00" });
    clock.set(NIGHT_TIME);
    await cronWrites(true);
    // 07:00 in Athens, an hour before the briefing is due.
    clock.set("2026-12-26T05:00:01Z");
    expect(await passAlerts({ ...options(), zone: "Europe/Athens" })).toEqual({
      sent: 1,
      dropped: 0,
    });
    const [reply] = await repliesOf();
    expect(reply?.parts.join()).toContain("χάπια");
  });

  it("a number that the owner has taken out of the file gets nothing more, also when its days are not over", async () => {
    subscribeAlerts(home.home, "15555550101", UNTIL);
    await cronWrites();
    const allows = (destination: string) => destination !== "15555550101";
    expect(await passAlerts({ ...options(), allows })).toEqual({ sent: 0, dropped: 1 });
    expect(await repliesOf()).toEqual([]);
    expect(events.map(({ code }) => code)).toEqual(["ERR_NOT_SUBSCRIBED"]);
  });

  it("a morning message that a kill has left before the outbox is not sent after the owner has unsubscribed, and its rows are closed", async () => {
    subscribeAlerts(home.home, DESTINATION, UNTIL);
    await rowOf("held", "held in the night", "job-1");
    const [row] = await waitingRows(home.system, ALERT_TARGET);
    MorningBook.open(home.home).change({
      sending: {
        ...{ day: "2026-12-25", key: "hx-morning", chat_id: DESTINATION, parts: ["words"] },
        ...{ rows: [row?.outbox_id ?? ""], digest: true, window_until_ms: 1 },
      },
    });
    unsubscribeAlerts(home.home);
    expect(await passAlerts(options())).toEqual({ sent: 0, dropped: 1 });
    expect(await repliesOf()).toEqual([]);
    expect(await waitingRows(home.system, ALERT_TARGET)).toEqual([]);
    const { state } = MorningBook.open(home.home);
    expect(state.sending).toBeUndefined();
    // Nobody has read this digest, so its changes are in the next one.
    expect(state.done_day).toBeUndefined();
  });
});
