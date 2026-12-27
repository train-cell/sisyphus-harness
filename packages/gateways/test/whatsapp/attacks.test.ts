/**
 * Attacks on the owner's yes from the phone (plan §13 function 3, H15, Appendix B). Each one tries to get a yes that the owner has not given,
 * to see a question from another chat, or to try more codes than the kernel allows. The kernel is the real one, the account of the owner is a
 * paired device that acts for the owner, and what stops an attack is looked for in the kernel: the question stays open, or is decided once.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { SimClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { startWhatsapp, type WhatsAppChannel } from "../../src/whatsapp/channel.ts";
import { allowApprovals } from "../../src/whatsapp/device.ts";
import { say } from "../../src/whatsapp/words.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { played } from "../support/played-numbers.ts";
import { playedTransport } from "../support/played-transport.ts";
import { makeCard } from "./cards.ts";
import { setWhatsApp } from "./support.ts";

const OWNER = "15555550100";
const SUPPORT = join(import.meta.dirname, "..", "support");

let home: TestHome;
let channel: FakeChannel;
let clock: SimClock;
let running: WhatsAppChannel | undefined;
let seq = 0;

beforeEach(async () => {
  home = await openHome({ keepsSecrets: true });
  channel = await startFakeChannel();
  clock = new SimClock("2026-12-25T07:00:00Z");
  seq = 0;
  await setWhatsApp(home.owner, true);
  await allowApprovals(home.owner, home.system, home.home);
});
afterEach(async () => {
  await stop();
  await channel.close();
  await home.close();
});

async function start(): Promise<void> {
  running = await startWhatsapp({
    kernel: home.system,
    appHome: home.home,
    env: { APP_GATEWAY_MODE: "mock" },
    clock,
    url: channel.url,
    transport: playedTransport(channel.url),
    account: played.assistant,
    ownerChat: played.owner,
    rules: played.rules,
    answer: async () => "the answer to a free text",
    note: () => undefined,
    pauseMs: 20,
  });
}
async function stop(): Promise<void> {
  await running?.close();
  running = undefined;
}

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
    received_at: "2026-12-25T07:00:00Z",
    ...over,
  };
}

const texts = (): string[] => channel.arrived().map(({ text }) => text);
const heard = (words: string): number => texts().filter((text) => text.includes(words)).length;
const hears = (words: string, times = 1) =>
  expect
    .poll(() => (heard(words) === times ? "heard" : texts()), { interval: 20, timeout: 30_000 })
    .toBe("heard");

async function isOpen(approvalId: string): Promise<boolean> {
  const { questions } = await home.system.call("trust.approval_list", {});
  return questions.some(({ approval }) => approval.approval_id === approvalId);
}

/** Everything that came before has been handled: a question of the owner that comes after it has its answer. */
async function handled(): Promise<void> {
  const before = heard("Models set up") + heard("No model is set up");
  channel.push(owner("/models"));
  await expect
    .poll(() => heard("Models set up") + heard("No model is set up"), {
      interval: 20,
      timeout: 30_000,
    })
    .toBe(before + 1);
}

describe("somebody else says yes", () => {
  it("a @lid with the very digits of the owner's number is another person, and so is a stranger who writes in the owner's chat", async () => {
    await start();
    const card = await makeCard(home);
    await hears(card.short_code);
    const yes = `approve SIS-1 ${card.short_code}`;
    const lid = `${OWNER}@lid`;
    channel.push(owner(yes, { sender_id: lid, chat_id: lid }));
    channel.push(owner(yes, { sender_id: lid }));
    channel.push(owner(yes, { sender_id: "15555550177@s.whatsapp.net" }));
    channel.push(owner(yes, { chat_kind: "group", chat_id: "120363000000000000@g.us" }));
    await handled();
    expect(await isOpen(card.approval_id)).toBe(true);
    expect(heard(say("approval_allowed", "en"))).toBe(0);
    // Nobody but the owner heard anything.
    expect(new Set(channel.arrived().map(({ chat_id }) => chat_id))).toEqual(new Set([OWNER]));
  });

  it("the second allowed person can neither answer the question nor see it", async () => {
    await start();
    const card = await makeCard(home);
    await hears(card.short_code);
    const second = { sender_id: played.second, chat_id: played.second };
    for (const text of [`approve SIS-1 ${card.short_code}`, "reject SIS-1 no", "diff SIS-1"])
      channel.push(owner(text, second));
    await hears(say("refused_owner_only", "en"), 3);
    expect(await isOpen(card.approval_id)).toBe(true);
    const toSecond = channel.arrived().filter(({ chat_id }) => chat_id !== OWNER);
    expect(toSecond.map(({ text }) => text).join("\n")).not.toContain(card.command);
  });
});

describe("the owner's words where they do not belong", () => {
  it("what a question is about is shown in the chat of its card and in no other one", async () => {
    await start();
    const card = await makeCard(home);
    await hears(card.short_code);
    // The owner's own account in the chat of somebody else: the answer goes there, and that person reads it.
    channel.push(owner("diff SIS-1", { chat_id: played.second }));
    await hears(say("refused_foreign", "en"));
    const elsewhere = channel.arrived().filter(({ chat_id }) => chat_id !== OWNER);
    expect(elsewhere).toHaveLength(1);
    expect(elsewhere[0]?.text).not.toContain(card.command);
  });

  it("a yes with a condition behind the code is no yes: nobody reads the condition, so nothing is approved", async () => {
    await start();
    const card = await makeCard(home);
    await hears(card.short_code);
    for (const more of ["but only the first file", "όχι, λάθος", "\nreject SIS-1 no"])
      channel.push(owner(`approve SIS-1 ${card.short_code} ${more}`));
    await handled();
    expect(await isOpen(card.approval_id)).toBe(true);
    expect(heard(say("approval_allowed", "en")) + heard(say("approval_allowed", "el"))).toBe(0);
    // The owner hears the reason, not that a right code is wrong, and the same with a wrong code: the reply says nothing about the code.
    channel.push(owner("approve SIS-1 ZZZZ-ZZZZ but only the first file"));
    await hears(say("refused_more_words", "en", { id: "SIS-1" }), 3);
    expect(heard(say("refused_more_words", "el", { id: "SIS-1" }))).toBe(1);
  });

  it("a code in letters that only look like its own is not the code", async () => {
    await start();
    const card = await makeCard(home);
    await hears(card.short_code);
    const wide = card.short_code.replace(/[A-Z0-9]/gu, (sign) =>
      String.fromCodePoint((sign.codePointAt(0) ?? 0) + 0xfee0),
    );
    const GREEK: Record<string, string> = { A: "Α", B: "Β", E: "Ε", H: "Η", K: "Κ", M: "Μ" };
    const greek = card.short_code.replace(/[ABEHKM]/gu, (sign) => GREEK[sign] ?? sign);
    const looks = [wide, ...(greek === card.short_code ? [] : [greek])];
    for (const code of looks) channel.push(owner(`approve SIS-1 ${code}`));
    await handled();
    expect(await isOpen(card.approval_id)).toBe(true);
    // A code with Greek letters has its answer in Greek.
    expect(heard("wrong tries") + heard("λάθος προσπάθειες")).toBe(looks.length);
  });
});

describe("more codes than the kernel allows", () => {
  it("after five wrong codes the right one does not count either, whatever is changed: the card, the device, the channel, the kernel or the clock", async () => {
    await start();
    const card = await makeCard(home);
    await hears(card.short_code);
    for (let n = 2; n < 7; n += 1) channel.push(owner(`approve SIS-1 ZZZZ-ZZZ${n}`));
    await hears("wrong tries", 5);
    const other = await makeCard(home, "cp c d");
    await hears(other.short_code);
    const TOO_MANY = say("refused_too_many_codes", "en");
    channel.push(owner(`approve SIS-1 ${card.short_code}`));
    await hears(TOO_MANY, 1);
    // Another question, and another phone of the same person.
    const phone = { sender_id: `${OWNER}:9@s.whatsapp.net`, chat_id: `${OWNER}:9@s.whatsapp.net` };
    channel.push(owner(`approve SIS-2 ${other.short_code}`, phone));
    await hears(TOO_MANY, 2);
    expect([await isOpen(card.approval_id), await isOpen(other.approval_id)]).toEqual([true, true]);
    // A new channel, a new kernel, and a day later on the clock of the program.
    await stop();
    await home.crashAndRestart();
    clock.advance(86_400_000);
    await start();
    channel.push(
      owner(`approve SIS-1 ${card.short_code}`, { received_at: "2026-12-26T07:00:00Z" }),
    );
    await hears(TOO_MANY, 3);
    expect([await isOpen(card.approval_id), await isOpen(other.approval_id)]).toEqual([true, true]);
    expect(heard(say("approval_allowed", "en"))).toBe(0);
  });
});

/** A program of the tests as its own process, with its output as it comes. */
function program(name: string, env: Record<string, string>) {
  const child: ChildProcess = spawn(process.execPath, [join(SUPPORT, name)], {
    env: { ...process.env, GW_APP_HOME: home.home, ...env },
    stdio: ["pipe", "pipe", "inherit"],
  });
  let said = "";
  child.stdout?.on("data", (piece) => {
    said += String(piece);
  });
  const ended = new Promise<void>((done) => child.once("close", () => done()));
  const end = async (signal: NodeJS.Signals): Promise<void> => {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    await ended;
  };
  onTestFinished(() => end("SIGKILL"));
  const says = (words: string) =>
    expect.poll(() => said, { interval: 20, timeout: 60_000 }).toContain(words);
  return { child, ended, end, says, said: () => said };
}

describe("one yes, one decision", () => {
  it("two processes that answer at once with the right code, one yes and one no: the kernel takes exactly one", async () => {
    const card = await makeCard(home);
    const { questions } = await home.system.call("trust.approval_list", {});
    const question = questions.find(({ approval }) => approval.approval_id === card.approval_id);
    const answer = (decision: "approved" | "denied") =>
      program("answer-main.ts", {
        GW_ANSWER: JSON.stringify({
          approval_id: card.approval_id,
          decision,
          decided_by_surface: "whatsapp",
          decision_revision: question?.approval.decision_revision,
          decided_utc: "2026-12-25T07:00:00Z",
          short_code: card.short_code,
        }),
      });
    const both = [answer("approved"), answer("denied")];
    for (const { says } of both) await says("ready");
    for (const { child } of both) child.stdin?.write("go\n");
    await Promise.all(both.map(({ ended }) => ended));
    const ends = both.map(({ said }) => said().split("\n")[1]);
    expect(ends.filter((end) => end === "taken")).toHaveLength(1);
    expect(ends.filter((end) => end?.startsWith("ERR_"))).toHaveLength(1);
    expect(await isOpen(card.approval_id)).toBe(false);
  });

  it("a yes whose channel is killed after the kernel took it and before the owner heard it is still told as taken, once, and a new yes as too late", async () => {
    const card = await makeCard(home);
    const mark = join(home.home, "held");
    const env = { GW_CHANNEL_URL: channel.url };
    const held = program("whatsapp-main.ts", {
      ...env,
      GW_HOLD_WORDS: say("approval_allowed", "en"),
      GW_HOLD_MARK: mark,
    });
    await hears(card.short_code);
    channel.push(owner(`approve SIS-1 ${card.short_code}`));
    await expect.poll(() => existsSync(mark), { interval: 20, timeout: 60_000 }).toBe(true);
    // The kernel has the yes, and nobody has told the owner.
    expect(await isOpen(card.approval_id)).toBe(false);
    expect(heard(say("approval_allowed", "en"))).toBe(0);
    await held.end("SIGKILL");

    const next = program("whatsapp-main.ts", env);
    await next.says("started");
    await hears(say("approval_allowed", "en"));
    expect(heard(say("refused_closed", "en"))).toBe(0);
    channel.push(owner(`approve SIS-1 ${card.short_code}`));
    await hears(say("refused_closed", "en"));
    expect(heard(say("approval_allowed", "en"))).toBe(1);
    await next.end("SIGKILL");
  });

  it("a no that somebody gave at the computer meanwhile is not told as the owner's yes", async () => {
    const card = await makeCard(home);
    await start();
    await hears(card.short_code);
    await stop();
    const { questions } = await home.system.call("trust.approval_list", {});
    const revision = questions[0]?.approval.decision_revision ?? 0;
    await home.owner.call("trust.approval_resolve", {
      approval_id: card.approval_id,
      decision: "denied",
      decided_by: { kind: "owner", id: "owner" },
      decided_by_surface: "tui",
      decision_revision: revision,
      decided_utc: "2026-12-25T07:00:00Z",
    } as never);
    // The message came while no channel worked, and it is handled after the no.
    channel.push(owner(`approve SIS-1 ${card.short_code}`));
    await start();
    await hears(say("refused_closed", "en"));
    expect(heard(say("approval_allowed", "en"))).toBe(0);
  });
});
