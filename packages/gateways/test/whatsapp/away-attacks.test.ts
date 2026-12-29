/**
 * Attacks on `/away on|off` (plan §13, function 6, D80), over the real channel and the real kernel: who can switch it, with which kind of a
 * message, at which time, how often, and what is left when the kernel dies beside it. The computer of these tests has no battery, and no test
 * keeps this one awake: a debug kernel starts no program for that.
 */
import { SimClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { awayText } from "../../src/whatsapp/away-answer.ts";
import { startWhatsapp, type WhatsAppChannel } from "../../src/whatsapp/channel.ts";
import { say } from "../../src/whatsapp/words.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { played } from "../support/played-numbers.ts";
import { playedTransport } from "../support/played-transport.ts";
import { setWhatsApp } from "./support.ts";

const HOUR = 3_600_000;
const GROUP = { chat_kind: "group", chat_id: "120363000000000000@g.us" };

let home: TestHome;
let channel: FakeChannel;
let running: WhatsAppChannel | undefined;
let began = 0;
let seq = 0;

beforeEach(async () => {
  home = await openHome();
  channel = await startFakeChannel();
  await setWhatsApp(home.owner, true);
  seq = 0;
  began = Date.now();
  running = await startWhatsapp({
    kernel: home.system,
    appHome: home.home,
    env: { APP_GATEWAY_MODE: "mock" },
    // The kernel ends the mode by the clock of the computer, so this one says the same.
    clock: new SimClock(new Date(began).toISOString()),
    url: channel.url,
    transport: playedTransport(channel.url),
    account: played.assistant,
    ownerChat: played.owner,
    rules: played.rules,
    answer: async () => "the answer to a free text",
    note: () => undefined,
    pauseMs: 20,
  });
});
afterEach(async () => {
  await running?.close();
  running = undefined;
  await channel.close();
  await home.close();
});

/** A message of the owner in the owner's chat, sent now, when nothing else is said. */
function owner(text: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  seq += 1;
  return {
    channel: "whatsapp",
    account: played.assistant,
    message_id: `WA-${seq}`,
    sender_id: played.owner,
    chat_id: played.owner,
    chat_kind: "private",
    kind: "text",
    text,
    received_at: new Date(began).toISOString(),
    ...over,
  };
}

const status = () => home.system.call("kernel.away_mode_status", {});
const heard = (words: string): number =>
  channel.arrived().filter(({ text }) => text.includes(words)).length;

/** Everything that came before has been handled: a question of the owner that comes after it has its answer. */
async function handled(): Promise<void> {
  const answers = () => heard("Models set up") + heard("No model is set up");
  const before = answers();
  channel.push(owner("/models"));
  await expect.poll(answers, { interval: 20, timeout: 30_000 }).toBe(before + 1);
}
const ON = "Away mode is on until";

describe("only a command that the owner has typed in the owner's own chat switches it", () => {
  it("not another person, a group, a forwarded text, an edit, a voice note, a picture, or a sentence with the words in it", async () => {
    const second = { sender_id: played.second };
    for (const text of ["/away on", "/λείπω ναι"])
      for (const over of [
        { ...second, chat_id: played.second },
        second,
        { chat_id: played.second },
        GROUP,
        { ...GROUP, ...second },
        { sender_id: "15555550100@lid", chat_id: "15555550100@lid" },
        { sender_id: "15555550177@s.whatsapp.net" },
        { forwarded: true },
        { kind: "edited" },
        { kind: "voice", media_ref: "sound-1" },
        { kind: "unread" },
      ])
        channel.push(owner(text, over));
    for (const text of [
      "away on",
      "please /away on",
      "/away",
      "/away on 48h",
      "/away on off",
      "> /away on",
    ])
      channel.push(owner(text));
    await handled();
    expect(await status()).toMatchObject({ is_on: false, since_utc: null, ended: null });
    expect(heard(ON)).toBe(0);
  });

  it("a command that quotes a message of somebody else is still typed by the owner", async () => {
    channel.push(owner("/away on", { reply_to: "WA-of-somebody" }));
    await handled();
    expect((await status()).is_on).toBe(true);
  });
});

describe("the time of the message", () => {
  it("a phone whose clock is days ahead gives no longer night", async () => {
    channel.push(owner("/away on", { received_at: new Date(began + 72 * HOUR).toISOString() }));
    await handled();
    const { is_on, until_utc } = await status();
    expect(is_on).toBe(true);
    expect(Date.parse(until_utc ?? "")).toBe(began + 10 * HOUR);
  });

  it("one that has lain for nine hours keeps the computer awake for the tenth, and one of eleven hours not at all", async () => {
    channel.push(owner("/away on", { received_at: new Date(began - 11 * HOUR).toISOString() }));
    await handled();
    expect((await status()).is_on).toBe(false);
    expect(heard(say("away_too_old", "en"))).toBe(1);
    channel.push(owner("/away on", { received_at: new Date(began - 9 * HOUR).toISOString() }));
    await handled();
    expect(Date.parse((await status()).until_utc ?? "")).toBe(began + HOUR);
  });
});

describe("how often", () => {
  it("the same message ten times, also with other words, is one command with one answer", async () => {
    const on = owner("/away on");
    for (let copy = 0; copy < 10; copy += 1) channel.push(on);
    channel.push({ ...on, text: "/away off" });
    await handled();
    expect((await status()).is_on).toBe(true);
    expect(heard(ON)).toBe(1);
    expect(heard(say("away_off", "en"))).toBe(0);
  });

  it("of messages in the same second the last one counts, in the order in which they came", async () => {
    for (const text of ["/away on", "/away off", "/away on", "/away off"])
      channel.push(owner(text));
    await handled();
    expect((await status()).is_on).toBe(false);
    for (const text of ["/away off", "/away on"]) channel.push(owner(text));
    await handled();
    expect((await status()).is_on).toBe(true);
    expect([heard(ON), heard(say("away_off", "en"))]).toEqual([3, 3]);
  });
});

describe("a kernel that dies", () => {
  it("has the command and not the mode: handled again it begins nothing, and an old end ends nothing newer", async () => {
    await running?.close();
    running = undefined;
    const message = (key: string) => ({
      key,
      said_ms: Date.now(),
      now_ms: Date.now(),
      zone: "Europe/Athens",
    });
    const [on, off] = [message("on"), message("off")];
    await awayText(home.system, "en", true, on);
    await awayText(home.system, "en", false, off);
    await awayText(home.system, "en", true, message("on-2"));
    await home.crashAndRestart();
    expect((await status()).is_on).toBe(false);
    expect(await awayText(home.system, "en", true, on)).toBe(say("away_ended", "en"));
    expect((await status()).is_on).toBe(false);
    await awayText(home.system, "en", true, message("on-3"));
    expect(await awayText(home.system, "en", false, off)).toContain(ON);
    expect((await status()).is_on).toBe(true);
  });
});
