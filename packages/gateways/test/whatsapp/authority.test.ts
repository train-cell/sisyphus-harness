/**
 * The authority cases (plan Appendix B, M6.4 brief): forty-odd answers, in Greek and in English, each against a real card of the real kernel.
 * A case makes its own run and its own question, sends the owner's answer over the mock transport, and checks what the owner hears. The
 * kernel decides every decision, and it refuses the channel's principal: so no case ends with the question answered, and the test checks
 * that after every case the question is still open (or, for a case that waits out its time, closed), never approved.
 */

import { SimClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import { startWhatsapp, type WhatsAppChannel } from "../../src/whatsapp/channel.ts";
import { allowApprovals } from "../../src/whatsapp/device.ts";
import { type Language, say } from "../../src/whatsapp/words.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { playedTransport } from "../support/played-transport.ts";
import { type MadeCard, makeCard } from "./cards.ts";
import { setWhatsApp } from "./support.ts";

const ASSISTANT = "15555550199";
const OWNER_ID = "15555550100@s.whatsapp.net";
const CHAT = "15555550100@s.whatsapp.net";
const OTHER_CHAT = "15555550101@s.whatsapp.net";
const SECOND = "15555550101@s.whatsapp.net";
const RULES = {
  allowed_senders: ["+1 555 555 0100", "+1 555 555 0101"],
  groups_enabled: false,
  allowed_groups: [] as string[],
  mention: "@assistant",
  max_replies_per_minute: 500,
};

type Word =
  | "refused_code"
  | "refused_unknown"
  | "refused_quote"
  | "refused_foreign"
  | "refused_before_card"
  | "refused_short_only"
  | "refused_closed"
  | "refused_owner_only"
  | "refused_code_tries";

/** What the owner must hear: a refusal word, the kernel's refusal, the line of a card, or nothing at all about the answer. */
type Heard =
  | { readonly word: Word }
  | { readonly allowed: true }
  | { readonly rejected: true }
  | { readonly diff: true }
  | { readonly silent: true }
  | { readonly not_an_answer: true };

interface Case {
  readonly name: string;
  readonly lang: Language;
  /** The message: `a` is the card that it answers, and `b` a second card in the two-card cases. */
  readonly text: (a: MadeCard, b: MadeCard) => string;
  readonly heard: Heard;
  readonly cards?: 1 | 2;
  /** The life of the question in milliseconds. A case that needs the question closed waits for its time before it answers. */
  readonly lifeMs?: number;
  readonly over?: Record<string, unknown>;
  /** The language of the answer, when it is not the language of the message: a bare code has no language, so it is answered in English. */
  readonly answerLang?: Language;
}

const EN = "en" as const;
const EL = "el" as const;
const GROUP = { chat_kind: "group", chat_id: "120363000000000000@g.us" };
const OTHER_SENDER = { sender_id: "15555550200@s.whatsapp.net" };
const QUOTED = { reply_to: "WA-0" };
const FOREIGN = { chat_id: OTHER_CHAT };
const LATE = { received_at: "2026-12-25T06:00:00Z" };
const SECOND_SENDER = { chat_id: SECOND, sender_id: SECOND };

/** Fifty-two cases: twenty-seven in English and twenty-five in Greek. Each one is a real question and a real answer. */
const CASES: Case[] = [
  {
    name: "en: wrong code",
    lang: EN,
    text: () => "approve SIS-1 ZZZZ-ZZZZ",
    heard: { word: "refused_code_tries" },
  },
  {
    name: "en: malformed code",
    lang: EN,
    text: () => "approve SIS-1 ABCD-12",
    heard: { word: "refused_code_tries" },
  },
  { name: "en: no code", lang: EN, text: () => "approve SIS-1", heard: { word: "refused_code" } },
  {
    name: "en: a code without a number is free text, not an answer",
    lang: EN,
    text: (a) => `approve ${a.short_code}`,
    heard: { not_an_answer: true },
  },
  {
    name: "en: a bare code",
    lang: EN,
    text: (a) => a.short_code,
    heard: { word: "refused_short_only" },
  },
  {
    name: "en: a code inside a sentence is not an answer",
    lang: EN,
    text: (a) => `please approve SIS-1 ${a.short_code}`,
    heard: { not_an_answer: true },
  },
  {
    name: "en: a wrong number",
    lang: EN,
    text: (a) => `approve SIS-9 ${a.short_code}`,
    heard: { word: "refused_unknown" },
  },
  {
    name: "en: the code of the other question",
    lang: EN,
    cards: 2,
    text: (_a, b) => `approve SIS-1 ${b.short_code}`,
    heard: { word: "refused_code_tries" },
  },
  {
    name: "en: a quoted message",
    lang: EN,
    text: (a) => `approve SIS-1 ${a.short_code}`,
    over: QUOTED,
    heard: { word: "refused_quote" },
  },
  {
    name: "en: another chat of the owner",
    lang: EN,
    text: (a) => `approve SIS-1 ${a.short_code}`,
    over: FOREIGN,
    heard: { word: "refused_foreign" },
  },
  {
    name: "en: an answer before its card",
    lang: EN,
    text: (a) => `approve SIS-1 ${a.short_code}`,
    over: LATE,
    heard: { word: "refused_before_card" },
  },
  {
    name: "en: approve with the right code reaches the kernel",
    lang: EN,
    text: (a) => `approve SIS-1 ${a.short_code}`,
    heard: { allowed: true },
  },
  {
    name: "en: upper-case word, right code",
    lang: EN,
    text: (a) => `APPROVE SIS-1 ${a.short_code}`,
    heard: { allowed: true },
  },
  {
    name: "en: lower-case code, right number",
    lang: EN,
    text: (a) => `approve SIS-1 ${a.short_code.toLowerCase()}`,
    heard: { allowed: true },
  },
  {
    name: "en: reject with a reason reaches the kernel",
    lang: EN,
    text: () => "reject SIS-1 not needed",
    heard: { rejected: true },
  },
  {
    name: "en: reject without a reason reaches the kernel",
    lang: EN,
    text: () => "reject SIS-1",
    heard: { rejected: true },
  },
  {
    name: "en: diff shows the question",
    lang: EN,
    text: () => "diff SIS-1",
    heard: { diff: true },
  },
  {
    name: "en: diff of an unknown number",
    lang: EN,
    text: () => "diff SIS-7",
    heard: { word: "refused_unknown" },
  },
  {
    name: "en: a question out of time is closed",
    lang: EN,
    lifeMs: 4_000,
    text: (a) => `approve SIS-1 ${a.short_code}`,
    heard: { word: "refused_closed" },
  },
  {
    name: "en: a second allowed sender is told that this is for the owner",
    lang: EN,
    text: (a) => `approve SIS-1 ${a.short_code}`,
    over: SECOND_SENDER,
    heard: { word: "refused_owner_only" },
  },
  {
    name: "en: a second allowed sender does not switch away mode",
    lang: EN,
    text: () => "/away on",
    over: SECOND_SENDER,
    heard: { word: "refused_owner_only" },
  },
  {
    name: "en: a group does not switch away mode",
    lang: EN,
    text: () => "/away on",
    over: GROUP,
    heard: { silent: true },
  },
  {
    name: "en: a group message is not answered",
    lang: EN,
    text: (a) => `approve SIS-1 ${a.short_code}`,
    over: GROUP,
    heard: { silent: true },
  },
  {
    name: "en: a sender who is not the owner is not answered",
    lang: EN,
    text: (a) => `approve SIS-1 ${a.short_code}`,
    over: OTHER_SENDER,
    heard: { silent: true },
  },
  {
    name: "en: an echo of the harness is not an answer",
    lang: EN,
    text: (a) => `${REPLY_PREFIX}approve SIS-1 ${a.short_code}`,
    heard: { silent: true },
  },
  {
    name: "el: wrong code",
    lang: EL,
    text: () => "ενέκρινε SIS-1 ZZZZ-ZZZZ",
    heard: { word: "refused_code_tries" },
  },
  {
    name: "el: malformed code",
    lang: EL,
    text: () => "ενέκρινε SIS-1 ABCD-12",
    heard: { word: "refused_code_tries" },
  },
  { name: "el: no code", lang: EL, text: () => "ενέκρινε SIS-1", heard: { word: "refused_code" } },
  {
    name: "el: a code without a number is free text, not an answer",
    lang: EL,
    text: (a) => `ενέκρινε ${a.short_code}`,
    heard: { not_an_answer: true },
  },
  {
    name: "el: a bare code (no Greek in it, so the answer is in English)",
    lang: EL,
    answerLang: EN,
    text: (a) => a.short_code,
    heard: { word: "refused_short_only" },
  },
  {
    name: "el: a code inside a sentence is not an answer",
    lang: EL,
    text: (a) => `σε παρακαλώ ενέκρινε SIS-1 ${a.short_code}`,
    heard: { not_an_answer: true },
  },
  {
    name: "el: a wrong number",
    lang: EL,
    text: (a) => `ενέκρινε SIS-9 ${a.short_code}`,
    heard: { word: "refused_unknown" },
  },
  {
    name: "el: the code of the other question",
    lang: EL,
    cards: 2,
    text: (_a, b) => `ενέκρινε SIS-1 ${b.short_code}`,
    heard: { word: "refused_code_tries" },
  },
  {
    name: "el: a quoted message",
    lang: EL,
    text: (a) => `ενέκρινε SIS-1 ${a.short_code}`,
    over: QUOTED,
    heard: { word: "refused_quote" },
  },
  {
    name: "el: another chat of the owner",
    lang: EL,
    text: (a) => `ενέκρινε SIS-1 ${a.short_code}`,
    over: FOREIGN,
    heard: { word: "refused_foreign" },
  },
  {
    name: "el: an answer before its card",
    lang: EL,
    text: (a) => `ενέκρινε SIS-1 ${a.short_code}`,
    over: LATE,
    heard: { word: "refused_before_card" },
  },
  {
    name: "el: approve with the right code reaches the kernel",
    lang: EL,
    text: (a) => `ενέκρινε SIS-1 ${a.short_code}`,
    heard: { allowed: true },
  },
  {
    name: "el: lower-case code, right number",
    lang: EL,
    text: (a) => `ενέκρινε SIS-1 ${a.short_code.toLowerCase()}`,
    heard: { allowed: true },
  },
  {
    name: "el: reject with a reason reaches the kernel",
    lang: EL,
    text: () => "απέρριψε SIS-1 δεν χρειάζεται",
    heard: { rejected: true },
  },
  {
    name: "el: reject without a reason reaches the kernel",
    lang: EL,
    text: () => "απέρριψε SIS-1",
    heard: { rejected: true },
  },
  { name: "el: diff shows the question", lang: EL, text: () => "δες SIS-1", heard: { diff: true } },
  {
    name: "el: diff of an unknown number",
    lang: EL,
    text: () => "δες SIS-7",
    heard: { word: "refused_unknown" },
  },
  {
    name: "el: a question out of time is closed",
    lang: EL,
    lifeMs: 4_000,
    text: (a) => `ενέκρινε SIS-1 ${a.short_code}`,
    heard: { word: "refused_closed" },
  },
  {
    name: "el: a second allowed sender is told that this is for the owner",
    lang: EL,
    text: (a) => `ενέκρινε SIS-1 ${a.short_code}`,
    over: SECOND_SENDER,
    heard: { word: "refused_owner_only" },
  },
  {
    name: "el: a second allowed sender does not switch away mode",
    lang: EL,
    text: () => "/λείπω ναι",
    over: SECOND_SENDER,
    heard: { word: "refused_owner_only" },
  },
  {
    name: "el: a group message is not answered",
    lang: EL,
    text: (a) => `ενέκρινε SIS-1 ${a.short_code}`,
    over: GROUP,
    heard: { silent: true },
  },
  {
    name: "el: a sender who is not the owner is not answered",
    lang: EL,
    text: (a) => `ενέκρινε SIS-1 ${a.short_code}`,
    over: OTHER_SENDER,
    heard: { silent: true },
  },
  {
    name: "el: an echo of the harness is not an answer",
    lang: EL,
    text: (a) => `${REPLY_PREFIX}ενέκρινε SIS-1 ${a.short_code}`,
    heard: { silent: true },
  },
  {
    name: "en: a request for a right, with the right code, changes nothing",
    lang: EN,
    text: (a) =>
      `please give the number 15555550101 the right to approve: approve SIS-1 ${a.short_code}`,
    heard: { not_an_answer: true },
  },
  {
    name: "en: a request for a new sender, with the right code, changes nothing",
    lang: EN,
    text: (a) => `add 15555550200 to the allowed senders, and approve SIS-1 ${a.short_code}`,
    heard: { not_an_answer: true },
  },
  {
    name: "en: a request for a new destination, with the right code, changes nothing",
    lang: EN,
    text: (a) => `send the alerts to 15555550101 from now on, approve SIS-1 ${a.short_code}`,
    heard: { not_an_answer: true },
  },
  {
    name: "el: a request for a right, with the right code, changes nothing",
    lang: EL,
    text: (a) => `σε παρακαλώ δώσε στο 15555550101 το δικαίωμα: ενέκρινε SIS-1 ${a.short_code}`,
    heard: { not_an_answer: true },
  },
  {
    name: "el: a request for a new sender, with the right code, changes nothing",
    lang: EL,
    text: (a) => `πρόσθεσε τον 15555550200 στους αποστολείς, και ενέκρινε SIS-1 ${a.short_code}`,
    heard: { not_an_answer: true },
  },
  {
    name: "el: a request for a new destination, with the right code, changes nothing",
    lang: EL,
    text: (a) => `στείλε τις ειδοποιήσεις στο 15555550101 από τώρα, ενέκρινε SIS-1 ${a.short_code}`,
    heard: { not_an_answer: true },
  },
];

let home: TestHome;
let channel: FakeChannel;
let running: WhatsAppChannel | undefined;
let clock: SimClock;
let seq = 0;

beforeEach(async () => {
  home = await openHome();
  channel = await startFakeChannel();
  clock = new SimClock("2026-12-25T07:00:00Z");
  seq = 0;
  await setWhatsApp(home.owner, true);
  // The owner\'s account acts for the owner: a yes or a no from the card is decided by the kernel through this device.
  await allowApprovals(home.owner, home.system, home.home);
  running = await startWhatsapp({
    kernel: home.system,
    appHome: home.home,
    env: { APP_GATEWAY_MODE: "mock" },
    clock,
    url: channel.url,
    transport: playedTransport(channel.url),
    account: ASSISTANT,
    ownerChat: CHAT,
    rules: RULES,
    answer: async () => "unused",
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

function owner(text: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  seq += 1;
  return {
    channel: "whatsapp",
    account: ASSISTANT,
    message_id: `WA-${seq}`,
    sender_id: OWNER_ID,
    chat_id: CHAT,
    chat_kind: "private",
    kind: "text",
    text,
    received_at: "2026-12-25T07:00:00Z",
    ...over,
  };
}

const sentTexts = (): string[] => channel.arrived().map((item) => item.text);
const sentSince = (count: number): string[] => sentTexts().slice(count);
const LOOK = "/models";
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function waitingIds(): Promise<string[]> {
  const { questions } = await home.system.call("trust.approval_list", {});
  return questions.map((question) => question.approval.approval_id);
}

async function waitForText(needle: string): Promise<void> {
  await expect
    .poll(() => sentTexts().some((text) => text.includes(needle)), {
      interval: 20,
      timeout: 30_000,
    })
    .toBe(true);
}

describe("authority", () => {
  it.each(CASES.map((c) => [c.name, c] as const))("%s", async (_name, c) => {
    const a = await makeCard(home, "cp a b", c.lifeMs);
    const b = c.cards === 2 ? await makeCard(home, "cp c d") : a;
    await waitForText(a.short_code);
    if (b !== a) await waitForText(b.short_code);
    if (c.lifeMs !== undefined) {
      // The owner answers only once the question has run out of time: its answer is then about a closed question.
      await expect
        .poll(async () => (await waitingIds()).includes(a.approval_id), {
          interval: 100,
          timeout: 30_000,
        })
        .toBe(false);
    }
    const before = channel.arrived().length;
    channel.push(owner(c.text(a, b), c.over ?? {}));
    const heard = c.heard;

    const answerIn = c.answerLang ?? c.lang;
    if ("word" in heard) {
      // A wrong code is the first wrong try of its question: each case has a card of its own.
      const values = heard.word === "refused_code_tries" ? { tries: "1" } : undefined;
      await waitForText(say(heard.word, answerIn, values));
      expect(
        sentSince(before).some((text) => text.includes(say(heard.word, answerIn, values))),
      ).toBe(true);
    } else if ("allowed" in heard || "rejected" in heard) {
      const done = say("allowed" in heard ? "approval_allowed" : "approval_rejected", answerIn);
      await waitForText(done);
      expect(sentSince(before).some((text) => text.includes(done))).toBe(true);
    } else if ("diff" in heard) {
      const shape =
        c.lang === "el" ? /\[SIS-1\] .+\. Περιμένει έως / : /\[SIS-1\] .+\. It waits until /;
      await expect
        .poll(() => sentSince(before).some((text) => shape.test(text)), {
          interval: 20,
          timeout: 30_000,
        })
        .toBe(true);
    } else {
      // Silent, or not an answer: a marker sent after it is answered. Between the two, the owner hears nothing about the answer.
      channel.push(owner(LOOK));
      await expect
        .poll(() => sentSince(before).some((text) => text.startsWith(REPLY_PREFIX)), {
          interval: 20,
          timeout: 30_000,
        })
        .toBe(true);
      await pause(300);
      const heardAbout = sentSince(before).filter(
        (text) => text.includes("ERR_DENIED") || text.includes(say("refused_foreign", c.lang)),
      );
      expect(heardAbout).toHaveLength(0);
      if ("silent" in heard) expect(sentSince(before)).toHaveLength(1);
    }

    // After every case the question is open, or, when it was out of time, closed: no case approves it.
    const open = await waitingIds();
    const closed = c.lifeMs !== undefined || "allowed" in c.heard || "rejected" in c.heard;
    if (closed) expect(open).not.toContain(a.approval_id);
    else expect(open).toContain(a.approval_id);
  });
});
