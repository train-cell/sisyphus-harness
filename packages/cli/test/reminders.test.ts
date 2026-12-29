/**
 * Reminders of the owner on WhatsApp (plan §13 function 5, R5). The text of the owner is read by cron's own reader; the answer shows what was
 * understood, and only a yes in the same private chat keeps it. The job, its blueprint and its moment are written by the real kernel, and the
 * message that a fired reminder sends goes through the real alerts pass of the channel. The clock is simulated and shared by the channel and
 * the scheduler of cron, so a test can sleep and restart the channel.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Worker as Thread } from "node:worker_threads";
import {
  BLUEPRINT_FORMAT,
  CronService,
  parseBlueprint,
  Scheduler,
  SimClock,
  type Worker,
  type Worktrees,
} from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPLY_PREFIX } from "../../gateways/src/core/echo.ts";
import { ALERT_TARGET } from "../../gateways/src/whatsapp/alerts.ts";
import { startWhatsapp, type WhatsAppChannel } from "../../gateways/src/whatsapp/channel.ts";
import { REMINDER_QUIET } from "../../gateways/src/whatsapp/reminders.ts";
import { alertsSubscription } from "../../gateways/src/whatsapp/subscription.ts";
import { type FakeChannel, startFakeChannel } from "../../gateways/test/support/fake-channel.ts";
import { playedTransport } from "../../gateways/test/support/played-transport.ts";
import { setWhatsApp } from "../../gateways/test/whatsapp/support.ts";
import { projectId } from "../src/work/project.ts";
import { Workshop } from "./support/workshop.ts";

const ASSISTANT = "15555550199";
const OWNER_ID = "15555550100@s.whatsapp.net";
const OWNER_NUMBER = "15555550100";
const OTHER_ID = "15555550102@s.whatsapp.net";
const ZONE = "Europe/Athens";
const RULES = {
  allowed_senders: ["+1 555 555 0100"],
  groups_enabled: false,
  allowed_groups: [] as string[],
  mention: "@assistant",
  max_replies_per_minute: 500,
};
const CORE_ANSWER = "core answer";
const START = "2026-12-25T07:00:00Z";

interface JobRow {
  readonly job_id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly next_run_utc: string | null;
  readonly quiet_hours: { start_local: string; end_local: string } | null;
  readonly delivery_channel: string | null;
}

let shop: Workshop;
let channel: FakeChannel;
let running: WhatsAppChannel | undefined;
let clock: SimClock;
let seq = 0;
let notes: unknown[] = [];

beforeEach(async () => {
  shop = await Workshop.open({ keepsSecrets: false });
  channel = await startFakeChannel();
  await setWhatsApp(shop.at.owner, true);
  clock = new SimClock(START);
  seq = 0;
  notes = [];
});
afterEach(async () => {
  await running?.close();
  running = undefined;
  await channel.close();
  await shop.close();
});

/** The channel of the owner's chat. A restart is the same call again, on the same home. */
async function start(): Promise<void> {
  running = await startWhatsapp({
    kernel: shop.at.system,
    appHome: shop.at.home,
    env: { APP_GATEWAY_MODE: "mock" },
    clock,
    url: channel.url,
    transport: playedTransport(channel.url),
    account: ASSISTANT,
    ownerChat: OWNER_ID,
    rules: RULES,
    // stands in: the core's answer to a free text, which these tests do not run: they check only the reminders.
    answer: async () => CORE_ANSWER,
    projects: async () => [{ project_id: projectId(shop.root), name: "harness" }],
    note: (entry) => {
      notes.push(entry);
    },
    pauseMs: 20,
    timezone: ZONE,
    subscriptions: { destinations: [OWNER_NUMBER], max_days: 30 },
  });
}

async function stop(): Promise<void> {
  await running?.close();
  running = undefined;
}

function from(words: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  seq += 1;
  return {
    channel: "whatsapp",
    account: ASSISTANT,
    message_id: `WA-${seq}`,
    sender_id: OWNER_ID,
    chat_id: OWNER_ID,
    chat_kind: "private",
    kind: "text",
    text: words,
    received_at: "2026-12-25T07:00:00Z",
    ...over,
  };
}

/** Everything the channel has sent to the owner, in one text. */
const reply = (): string =>
  channel
    .arrived()
    .map((delivery) => delivery.text)
    .join("\n");

/** The jobs that the kernel holds now, as cron lists them. */
async function jobs(): Promise<JobRow[]> {
  const page = (await shop.at.system.call("cron.list", {
    limit: 100,
    cursor: null,
  })) as unknown as {
    items: JobRow[];
  };
  return page.items;
}

/** The file in which the reminders of the owner are kept. */
const remindersFile = (): string => join(shop.at.home, "gateways", "whatsapp", "reminders.json");

/**
 * Reads the reminders file again and again in a thread of its own, and gives each state that it has seen: how many answers wait for a yes, how
 * many jobs are kept, and how many messages have their answer. A kill leaves one of these states and no other, since the file is replaced as
 * a whole.
 */
async function statesDuring(work: () => Promise<void>): Promise<string[]> {
  const seen = new Thread(
    `const { readFileSync } = require("node:fs");
     const { parentPort, workerData } = require("node:worker_threads");
     let isOver = false;
     const seen = new Set();
     parentPort.on("message", () => { isOver = true; });
     const look = () => {
       for (let n = 0; n < 2000; n += 1) {
         try {
           const { pending, saved, answered } = JSON.parse(readFileSync(workerData, "utf8"));
           seen.add([pending.length, saved.length, answered.length].join(" "));
         } catch {} // intentionally ignored: there is no file before the first request.
       }
       if (isOver) parentPort.postMessage([...seen]);
       else setImmediate(look);
     };
     look();`,
    { eval: true, workerData: remindersFile() },
  );
  try {
    await work();
    const states = new Promise<string[]>((done) => seen.once("message", done));
    seen.postMessage("over");
    return await states;
  } finally {
    await seen.terminate();
  }
}

/** The names of the damaged files that were kept beside the reminders file. */
const damagedFiles = (): string[] =>
  readdirSync(dirname(remindersFile())).filter((name) =>
    name.startsWith("reminders.json.damaged-"),
  );

/**
 * Sends one message twice, the same message both times, and waits until the first copy is answered. A free text of the owner comes after,
 * and its answer shows that the second copy was taken before it: the channel handles the messages of the owner one after the other.
 */
async function sendTwice(message: Record<string, unknown>, answered: string): Promise<void> {
  const before = mentions(answered);
  channel.push(message);
  channel.push(message);
  await expect.poll(() => mentions(answered), { timeout: 8_000 }).toBeGreaterThan(before);
  await say("ping", CORE_ANSWER);
}

/** How many times a phrase is in the replies the channel sent. */
const mentions = (word: string): number => reply().split(word).length - 1;

/** How many messages the channel sent that are exactly this text. */
const exactCount = (text: string): number =>
  channel.arrived().filter((delivery) => delivery.text === text).length;

/**
 * The scheduler of cron on the kernel of the workshop. stands in: a reminder starts no worker and no project copy, so the two that a task
 * job would need are refused here; a reminder that needed them would fail the test.
 */
function scheduler(): Scheduler {
  // stands in: a reminder starts no worker, so a start here is a failure of the test.
  const noWorker: Worker = {
    start: () => {
      throw new Error("a reminder starts no worker");
    },
  };
  // stands in: a reminder needs no project copy, so an open here is a failure of the test.
  const noCopy: Worktrees = {
    open: () => Promise.reject(new Error("a reminder needs no project copy")),
    close: () => Promise.resolve(null),
    pathOf: (name: string) => name,
  } as unknown as Worktrees;
  return new Scheduler({
    call: shop.at.system.call.bind(shop.at.system),
    clock,
    worker: noWorker,
    worktrees: noCopy,
    // stands in: a reminder holds no room for a task, so the list of running tasks is empty.
    room: async () => [],
    onNotice: () => undefined,
  });
}

/** Sends a text of the owner and waits until the channel has answered it with the given word. */
async function say(words: string, answered: string): Promise<void> {
  const before = mentions(answered);
  channel.push(from(words));
  try {
    await expect.poll(() => mentions(answered), { timeout: 8_000 }).toBeGreaterThan(before);
  } catch (error) {
    // The channel's own notes say why the answer did not come.
    expect(notes, `after "${words}"`).toEqual([]);
    expect(reply(), `after "${words}"`).toContain(answered);
    throw error;
  }
}

describe("a reminder asked in the owner's chat", () => {
  it("is a proposal in words that saves nothing until the owner says yes", async () => {
    await start();
    await say("θύμισέ μου αύριο στις 9 να πάρω τηλέφωνο", "Απάντησε ναι");
    expect(reply()).toContain("να πάρω τηλέφωνο");
    expect(await jobs()).toEqual([]);
  });

  it("is kept by one yes in the same chat, and a second yes keeps nothing more", async () => {
    await start();
    await say("θύμισέ μου αύριο στις 9 να πάρω τηλέφωνο", "Απάντησε ναι");
    await say("ναι", "Κρατήθηκε");
    const kept = await jobs();
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      name: "να πάρω τηλέφωνο",
      enabled: true,
      delivery_channel: ALERT_TARGET,
      next_run_utc: "2026-12-26T07:00:00.000Z",
    });
    await say("ναι", CORE_ANSWER);
    expect(await jobs()).toHaveLength(1);
  });

  it("a yes is kept, taken and answered in one write, so a kill at any moment leaves it wholly done or not done", async () => {
    await start();
    const states = await statesDuring(async () => {
      for (const at of [1, 2, 3, 4, 5]) {
        await say(`θύμισέ μου αύριο στις 9 να πάρω το ${at}`, `να πάρω το ${at}`);
        await say("ναι", "Κρατήθηκε");
      }
    });
    // An offer waits for its yes together with its own answer; a yes takes it away, keeps the job and has its answer.
    const allowed = [1, 2, 3, 4, 5].flatMap((n) => [`1 ${n - 1} ${2 * n - 1}`, `0 ${n} ${2 * n}`]);
    expect(states.filter((state) => !allowed.includes(state))).toEqual([]);
    expect(states).toContain("0 5 10");
  });

  it("the same words are a second reminder when the owner says yes to them again", async () => {
    await start();
    await say("θύμισέ μου αύριο στις 9 να πάρω τηλέφωνο", "Απάντησε ναι");
    await say("ναι", "Κρατήθηκε");
    await say("θύμισέ μου μεθαύριο στις 9 να πάρω τηλέφωνο", "Απάντησε ναι");
    await say("ναι", "Κρατήθηκε");
    const kept = await jobs();
    expect(kept.map((job) => job.next_run_utc).sort()).toEqual([
      "2026-12-26T07:00:00.000Z",
      "2026-12-27T07:00:00.000Z",
    ]);
    // Both are in the list, and a stop names them so that one can be chosen.
    await say("δείξε τις υπενθυμίσεις μου", "να πάρω τηλέφωνο (2) ·");
    await say("σταμάτησε την υπενθύμιση πάρω", "να πάρω τηλέφωνο, να πάρω τηλέφωνο (2)");
    await say("σταμάτησε την υπενθύμιση τηλέφωνο (2)", "Σταμάτησε: να πάρω τηλέφωνο (2)");
    expect((await jobs()).filter((job) => job.enabled)).toHaveLength(1);
    expect(notes).toEqual([]);
  });

  it("a name that another job has taken before the yes is said, and nothing is kept", async () => {
    await start();
    await say("θύμισέ μου αύριο στις 9 να πάρω τηλέφωνο", "Απάντησε ναι");
    const cron = new CronService({ call: shop.at.system.call.bind(shop.at.system), clock });
    const other = cron.propose({
      name: "να πάρω τηλέφωνο",
      text: "κάθε μέρα στις 7",
      timezone: ZONE,
      does: parseBlueprint({ format: BLUEPRINT_FORMAT, kind: "remind", text: "κάτι άλλο" }),
    });
    await cron.save(other);
    await say("ναι", "Η υπενθύμιση δεν κρατήθηκε.");
    expect(await jobs()).toHaveLength(1);
    expect(notes).toEqual([]);
  });

  it("a long text with characters that nobody sees is kept whole, under a short name without them", async () => {
    await start();
    const long = `να πάρω\u200e ${"πολλά 👨‍👩‍👧 ".repeat(12)}πράγματα`;
    await say(`θύμισέ μου αύριο στις 9 ${long}`, "Απάντησε ναι");
    await say("ναι", "Κρατήθηκε");
    const [job] = await jobs();
    expect(job?.name).toMatch(/^να πάρω πολλά 👨‍👩‍👧 /u);
    expect([...(job?.name ?? "")].length).toBeLessThanOrEqual(60);
    expect(notes).toEqual([]);
  });

  it("a book with something else in its lists is damaged too: it is kept beside, and the channel works", async () => {
    await start();
    await stop();
    writeFileSync(
      remindersFile(),
      JSON.stringify({ pending: [null], saved: [{ job_id: 7 }], answered: [] }),
    );
    await start();
    await say("ναι", CORE_ANSWER);
    expect(damagedFiles()).toHaveLength(1);
    await expect.poll(() => mentions("reminders.json.damaged-"), { timeout: 8_000 }).toBe(2);
    expect(notes).toEqual([]);
  });

  it("a reminder that comes twice is offered in the same words, and one yes keeps one job", async () => {
    await start();
    await sendTwice(from("θύμισέ μου αύριο στις 9 να πάρω τηλέφωνο"), "Απάντησε ναι");
    const offers = channel
      .arrived()
      .map((delivery) => delivery.text)
      .filter((text) => text.includes("Απάντησε ναι"));
    expect(new Set(offers).size).toBe(1);
    await say("ναι", "Κρατήθηκε");
    expect(await jobs()).toHaveLength(1);
    expect(notes).toEqual([]);
  });

  it("a stop that comes twice pauses the reminder once, and no note is written", async () => {
    await start();
    await say("θύμισέ μου αύριο στις 9 να πάρω τηλέφωνο", "Απάντησε ναι");
    await say("ναι", "Κρατήθηκε");
    await sendTwice(from("σταμάτησε την υπενθύμιση τηλέφωνο"), "Σταμάτησε: να πάρω τηλέφωνο");
    const kept = await jobs();
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ enabled: false });
    expect(notes).toEqual([]);
  });

  it("a /subscribe that comes twice writes the same subscription once", async () => {
    await start();
    await sendTwice(from("/subscribe 15555550100 7"), "Alerts go to");
    expect(alertsSubscription(shop.at.home)).toMatchObject({
      destination: OWNER_NUMBER,
      until_utc: "2027-01-01T07:00:00.000Z",
    });
    expect(notes).toEqual([]);
  });

  it("a half-written reminders file is kept beside under another name, the channel starts, and the owner is told once", async () => {
    await start();
    await say("θύμισέ μου αύριο στις 9 να πάρω τηλέφωνο", "Απάντησε ναι");
    await say("ναι", "Κρατήθηκε");
    await stop();
    const file = remindersFile();
    writeFileSync(file, readFileSync(file, "utf8").slice(0, 40));
    await start();
    await expect
      .poll(() => reply().includes("reminders.json.damaged-"), { timeout: 8_000 })
      .toBe(true);
    const aside = damagedFiles();
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(dirname(file), aside[0] ?? ""), "utf8")).toHaveLength(40);
    expect(await jobs()).toHaveLength(1);
    expect(notes).toEqual([]);
    // A restart does not say it again: the file was moved, and the sentence has its own key.
    const once = mentions("reminders.json.damaged-");
    await stop();
    await start();
    await say("ping", CORE_ANSWER);
    expect(mentions("reminders.json.damaged-")).toBe(once);
  });

  it("alerts wait while the record of the subscription is damaged, and the owner is told once and gets them again", async () => {
    await start();
    await say("/subscribe 15555550100 7", "Alerts go to");
    writeFileSync(join(dirname(remindersFile()), "alerts.json"), '{"destination":"1555');
    await shop.at.system.call("ledger.outbox_enqueue", {
      target: ALERT_TARGET,
      key: "waits",
      payload: { text: "an alert that waits" },
      next_retry_utc: clock.now().toISOString(),
    });
    await expect.poll(() => mentions("cannot be read"), { timeout: 8_000 }).toBe(1);
    // A yes in that time is kept, and says that no reminder comes for now.
    await say("remind me tomorrow at 9 to call mum", "I understood");
    await say("yes", "Reminders reach this chat only while it is subscribed");
    await new Promise((done) => setTimeout(done, 2_500));
    expect(mentions("cannot be read")).toBe(1);
    expect(mentions("an alert that waits")).toBe(0);
    expect(notes).toEqual([
      expect.objectContaining({ what: "answer_failed", code: "ERR_SUBSCRIPTION" }),
    ]);
    await say("/subscribe 15555550100 7", "Alerts go to");
    await expect.poll(() => mentions("an alert that waits"), { timeout: 8_000 }).toBe(1);
  });

  it("a list in the place of the reminders object is kept beside, and the channel starts empty", async () => {
    await start();
    await say("θύμισέ μου αύριο στις 9 να πάρω τηλέφωνο", "Απάντησε ναι");
    await say("ναι", "Κρατήθηκε");
    await stop();
    writeFileSync(remindersFile(), "[]");
    await start();
    await expect
      .poll(() => reply().includes("reminders.json.damaged-"), { timeout: 8_000 })
      .toBe(true);
    expect(damagedFiles()).toHaveLength(1);
    expect(await jobs()).toHaveLength(1);
    expect(notes).toEqual([]);
  });

  it("a yes of another person does not keep the reminder of the owner", async () => {
    await start();
    await say("θύμισέ μου αύριο στις 9 να πάρω τηλέφωνο", "Απάντησε ναι");
    channel.push(from("ναι", { sender_id: OTHER_ID, chat_id: OTHER_ID }));
    await say("ναι", "Κρατήθηκε");
    expect(await jobs()).toHaveLength(1);
    expect(reply()).not.toContain(CORE_ANSWER);
  });

  it("is listed in the chat, and a stop of one pauses it", async () => {
    await start();
    await say("θύμισέ μου αύριο στις 9 να πάρω τηλέφωνο", "Απάντησε ναι");
    await say("ναι", "Κρατήθηκε");
    await say("δείξε τις υπενθυμίσεις μου", "να πάρω τηλέφωνο ·");
    await say("σταμάτησε την υπενθύμιση τηλέφωνο", "Σταμάτησε: να πάρω τηλέφωνο");
    const [job] = await jobs();
    expect(job).toMatchObject({ enabled: false });
  });

  it("asks when a time has passed, and keeps nothing", async () => {
    await start();
    await say("θύμισέ μου χθες στις 9 να πάρω τηλέφωνο", "πέρασε");
    expect(await jobs()).toEqual([]);
  });

  it("asks which of two times is meant, and keeps nothing", async () => {
    await start();
    await say("θύμισέ μου αύριο στις 9 και στις 10 να πάρω τηλέφωνο", "Δεν κατάλαβα την ώρα");
    await say("θύμισέ μου αύριο ή μεθαύριο στις 9 να πάρω τηλέφωνο", "ποιο από τα δύο;");
    expect(reply()).toContain("Δεν κατάλαβα την ώρα");
    expect(await jobs()).toEqual([]);
  });

  it("a reminder for a day after the end of the subscription says that it will not come without a new one", async () => {
    await start();
    await say("/subscribe 15555550100 7", "Alerts go to");
    await say("remind me on 10 July at 9 to call mum", "I understood");
    await say("yes", "Reminders reach this chat only while it is subscribed");
    await say("remind me tomorrow at 9 to call dad", "I understood");
    await say("yes", "Kept. First:");
    expect(mentions("Reminders reach this chat only while it is subscribed")).toBe(1);
  });

  it("keeps the summer time of the zone of the owner", async () => {
    await start();
    await say("θύμισέ μου 10 Ιουλίου στις 9 να πάρω τηλέφωνο", "Απάντησε ναι");
    await say("ναι", "Κρατήθηκε");
    const [job] = await jobs();
    expect(job?.next_run_utc).toBe("2027-07-10T06:00:00.000Z");
  });

  it("keeps a named time inside quiet hours as it is, and holds the others by quiet hours", async () => {
    await start();
    await say("θύμισέ μου στις 23:30 να κοιμηθώ", "Απάντησε ναι");
    await say("ναι", "Κρατήθηκε");
    await say("θύμισέ μου στις 9 να πάρω", "Απάντησε ναι");
    await say("ναι", "Κρατήθηκε");
    const named = (await jobs()).find((job) => job.name === "να κοιμηθώ");
    const other = (await jobs()).find((job) => job.name === "να πάρω");
    expect(named).toMatchObject({ next_run_utc: "2026-12-25T21:30:00.000Z" });
    expect(named?.quiet_hours ?? null).toBeNull();
    expect(other?.quiet_hours).toEqual(REMINDER_QUIET);
  });

  it("fires once, after a restart of the channel and after sleep", async () => {
    await start();
    // The owner subscribes the chat to the alerts (R44), for a week: a reminder reaches the chat only through that subscription.
    await say("/subscribe 15555550100 7", "Alerts go to");
    await say("θύμισέ μου αύριο στις 9 να πάρω τηλέφωνο", "Απάντησε ναι");
    await say("ναι", "Κρατήθηκε");
    expect(reply()).not.toContain("subscribed to alerts");
    await stop();
    await start();
    clock.sleep(24 * 3_600_000);
    const cron = scheduler();
    expect(await cron.tick()).toBe("working");
    await cron.settled();
    // The alerts pass sends the reminder with the reply marker in front of it, as for every reply of the channel.
    await expect
      .poll(() => exactCount(`${REPLY_PREFIX}να πάρω τηλέφωνο`), { timeout: 8_000 })
      .toBe(1);
    expect(await cron.tick()).toBe("working");
    await cron.settled();
    await stop();
    await start();
    clock.sleep(3_600_000);
    await expect
      .poll(() => exactCount(`${REPLY_PREFIX}να πάρω τηλέφωνο`), { timeout: 8_000 })
      .toBe(1);
  });
});

/** How many messages of the briefing the channel sent to the owner. */
const briefingsSent = (): number =>
  channel.arrived().filter((delivery) => delivery.text.includes("Your briefing for today:")).length;

describe("the daily briefing asked in the owner's chat", () => {
  it("is offered for a time, and one yes keeps one daily job at that time in the owner's zone", async () => {
    await start();
    await say("/subscribe 15555550100 7", "Alerts go to");
    await say("/briefing 08:00", "Say yes here to keep it.");
    await say("yes", "Kept: a briefing every day at 08:00.");
    const kept = (await jobs()).filter((job) => job.name === "briefing");
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      enabled: true,
      delivery_channel: ALERT_TARGET,
      next_run_utc: "2026-12-26T06:00:00.000Z",
    });
    await say("yes", CORE_ANSWER);
    expect((await jobs()).filter((job) => job.name === "briefing")).toHaveLength(1);
  });

  it("is switched off by /briefing off, and the kept job is paused", async () => {
    await start();
    await say("/subscribe 15555550100 7", "Alerts go to");
    await say("/briefing 08:00", "Say yes here to keep it.");
    await say("yes", "Kept: a briefing every day at 08:00.");
    await say("/briefing off", "The briefing is off.");
    const [job] = (await jobs()).filter((item) => item.name === "briefing");
    expect(job).toMatchObject({ enabled: false });
  });

  it("another time takes the place of the first one, and a briefing that was switched off comes back", async () => {
    await start();
    await say("/subscribe 15555550100 7", "Alerts go to");
    await say("/briefing 08:00", "Say yes here to keep it.");
    await say("yes", "Kept: a briefing every day at 08:00.");
    await say("/briefing 09:30", "Say yes here to keep it.");
    await say("yes", "Kept: a briefing every day at 09:30.");
    const running = async () => (await jobs()).filter((job) => job.enabled);
    expect((await running()).map((job) => job.next_run_utc)).toEqual(["2026-12-25T07:30:00.000Z"]);
    await say("/briefing off", "The briefing is off.");
    expect(await running()).toEqual([]);
    await say("/briefing 08:00", "Say yes here to keep it.");
    await say("yes", "Kept: a briefing every day at 08:00.");
    expect((await running()).map((job) => job.next_run_utc)).toEqual(["2026-12-26T06:00:00.000Z"]);
    expect(notes).toEqual([]);
  });

  it("a request without a readable time is asked again, and nothing is kept", async () => {
    await start();
    await say("/briefing soon", "Say a time, for example");
    expect((await jobs()).filter((job) => job.name === "briefing")).toHaveLength(0);
  });

  it("is offered and kept in Greek when the owner asks in Greek", async () => {
    await start();
    await say("/subscribe 15555550100 7", "Alerts go to");
    await say("/ενημέρωση 08:00", "Πες ναι εδώ για να την κρατήσω.");
    await say("ναι", "Κρατήθηκε: ενημέρωση κάθε μέρα στις 08:00.");
    expect((await jobs()).filter((job) => job.name === "briefing")).toHaveLength(1);
  });

  it("at its time one message holds the briefing, and no second copy comes", async () => {
    await start();
    await say("/subscribe 15555550100 7", "Alerts go to");
    await say("/briefing 08:00", "Say yes here to keep it.");
    await say("yes", "Kept: a briefing every day at 08:00.");
    await stop();
    await start();
    clock.sleep(23 * 3_600_000);
    const cron = scheduler();
    expect(await cron.tick()).toBe("working");
    await cron.settled();
    await expect.poll(() => briefingsSent(), { timeout: 8_000 }).toBe(1);
    const sent = channel
      .arrived()
      .find((delivery) => delivery.text.includes("Your briefing for today:"));
    expect(sent?.text.startsWith(REPLY_PREFIX)).toBe(true);
    expect(sent?.text).toContain("No run has ended since yesterday.");
    await stop();
    await start();
    clock.sleep(3_600_000);
    await new Promise((done) => setTimeout(done, 1_500));
    expect(briefingsSent()).toBe(1);
  });
});
