/**
 * Answers to the cards of the kernel from WhatsApp (plan Appendix B, §13 function 3, M6.4 brief). The cards are real: each is a question that
 * the kernel asks about one shell command of a run. The layer passes the full answer on and never says yes by itself: the kernel is the one
 * that decides, and it refuses a channel, so these tests see every answer refused and every question still open.
 */

import { writeFileSync } from "node:fs";
import { SimClock } from "@harness/cron";
import { BRAND } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import { summaryIn } from "../../src/whatsapp/approvals.ts";
import { startWhatsapp, type WhatsAppChannel } from "../../src/whatsapp/channel.ts";
import { allowApprovals, deviceFileOf } from "../../src/whatsapp/device.ts";
import { say } from "../../src/whatsapp/words.ts";
import type { FakeChannel } from "../support/fake-channel.ts";
import { startFakeChannel } from "../support/fake-channel.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { playedTransport } from "../support/played-transport.ts";
import { askToWrite, type MadeCard, makeCard } from "./cards.ts";
import { setWhatsApp } from "./support.ts";

const ASSISTANT = "15555550199";
const OWNER_ID = "15555550100@s.whatsapp.net";
const CHAT = "15555550100@s.whatsapp.net";
const OTHER_CHAT = "15555550101@s.whatsapp.net";
const RULES = {
  allowed_senders: ["+1 555 555 0100"],
  groups_enabled: false,
  allowed_groups: [] as string[],
  mention: "@assistant",
  max_replies_per_minute: 50,
};

let home: TestHome;
let channel: FakeChannel;
let running: WhatsAppChannel | undefined;
let clock: SimClock;
let seq = 0;
/** What the channel has told the log, by code. */
const notes: string[] = [];

beforeEach(async () => {
  home = await openHome();
  channel = await startFakeChannel();
  clock = new SimClock("2026-12-25T07:00:00Z");
  seq = 0;
  await setWhatsApp(home.owner, true);
  await allowApprovals(home.owner, home.system, home.home);
  running = await startWhatsapp({
    kernel: home.system,
    appHome: home.home,
    env: { APP_GATEWAY_MODE: "mock" },
    clock,
    url: channel.url,
    transport: playedTransport(channel.url),
    account: ASSISTANT,
    rules: RULES,
    ownerChat: CHAT,
    answer: async () => "unused",
    note: (event) => notes.push(event.code),
    pauseMs: 20,
    timezone: "Europe/Athens",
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

/** The owner's status command comes after a question, so the cards of the kernel are sent before its answer. */
const LOOK = "/models";
const sentTexts = (): string[] => channel.arrived().map((item) => item.text);
const arrivals = (count: number) =>
  expect.poll(() => channel.arrived().length, { interval: 20, timeout: 30_000 }).toBe(count);
/** The kernel's own list of questions that wait, by ID. */
async function waitingIds(): Promise<string[]> {
  const { questions } = await home.system.call("trust.approval_list", {});
  return questions.map((question) => question.approval.approval_id);
}
/** Lets the channel see the question and send its card, then waits until the card is out. */
async function cardOut(card: Pick<MadeCard, "short_code">): Promise<string> {
  channel.push(owner(LOOK));
  await expect
    .poll(() => sentTexts().some((text) => text.includes(card.short_code)), {
      interval: 20,
      timeout: 30_000,
    })
    .toBe(true);
  const text = sentTexts().find((line) => line.includes(card.short_code)) ?? "";
  return text;
}

describe("approvals", () => {
  it("a card is sent to the owner's chat with its number and its code, once", async () => {
    const card = await makeCard(home);
    const text = await cardOut(card);
    expect(text).toContain("SIS-1");
    expect(text).toContain(`approve SIS-1 ${card.short_code}`);
    channel.push(owner(LOOK));
    await arrivals(3);
    expect(sentTexts().filter((line) => line.includes(card.short_code))).toHaveLength(1);
  });

  it("each half of a card is in its own language: what the kernel says about a command is said in Greek too, and the command stays as it is", async () => {
    const card = await makeCard(home, "cp a b");
    const text = await cardOut(card);
    const [greek = "", english = ""] = text.replace(REPLY_PREFIX, "").split("\n");
    expect(greek).toBe(
      `[SIS-1] Εκτέλεση στο "Δοκιμή": shell: cp a b. Απάντησε \`approve SIS-1 ${card.short_code}\`, \`diff SIS-1\` ή \`reject SIS-1 <αιτία>\`.`,
    );
    expect(english).toContain('[SIS-1] Run in "Δοκιμή": shell: cp a b. Reply');
    channel.push(owner("δες SIS-1"));
    await expect
      .poll(() => sentTexts().some((line) => line.includes("Περιμένει έως")), { timeout: 30_000 })
      .toBe(true);
    expect(sentTexts().at(-1)).toContain('Εκτέλεση στο "Δοκιμή": shell: cp a b.');
  });

  it("every form of the kernel's words about a command has its Greek one, and other words stay as they are", () => {
    const said = (summary: string) => summaryIn("el", summary);
    expect(said('Run in "a \\"b\\": x", folder "src/γ": ["rm","-r","old"]')).toBe(
      'Εκτέλεση στο "a \\"b\\": x", φάκελος "src/γ": ["rm","-r","old"]',
    );
    expect(
      said('Start a job of up to 3 h in "p": shell: echo Run in "x" … and 12 more characters'),
    ).toBe('Εργασία έως 3 ώρες στο "p": shell: echo Run in "x" … και χαρακτήρες ακόμα: 12');
    expect(said('Start a job of up to 1 h in "p": ["ls"]')).toBe(
      'Εργασία έως 1 ώρα στο "p": ["ls"]',
    );
    for (const other of ["Τρέχει make", "Send a message", 'Run in "p'])
      expect(said(other)).toBe(other);
    expect(summaryIn("en", 'Run in "p": ["ls"]')).toBe('Run in "p": ["ls"]');
  });

  it("its words about files have their Greek ones, and no name of a file is taken for a word", () => {
    const said = (summary: string) => summaryIn("el", summary);
    expect(said('Change in "p" with edit: "src/(new.txt" (+2 -1), "b" (new, +60) and 3 more')).toBe(
      'Αλλαγή στο "p" με edit: "src/(new.txt" (+2 -1), "b" (νέο, +60) και άλλα 3',
    );
    expect(
      said(
        'Change in "p" with write: "a" (new, +900), ".env" (its lines are not shown). 1 of these lines is not shown. 2 of the shown lines are not whole',
      ),
    ).toBe(
      'Αλλαγή στο "p" με write: "a" (νέο, +900), ".env" (οι γραμμές του δεν φαίνονται). Γραμμές που δεν φαίνονται: 1. Γραμμές που δεν είναι ολόκληρες: 2',
    );
    expect(said('Read in "p": "notes.md"')).toBe('Ανάγνωση στο "p": "notes.md"');
  });

  it("the card of a change of files says where its lines are, a yes from here is refused, and a no counts", async () => {
    const { approval_id, short_code } = await askToWrite(home, "νέο.txt", "δύο\nτρία\n");
    const card = await cardOut({ short_code });
    expect(card).toContain(`${BRAND.command} approve ${short_code}`);
    expect(card).toContain('Change in "Δοκιμή" with write: "νέο.txt" (new, +2)');
    expect(card).toContain('Αλλαγή στο "Δοκιμή" με write: "νέο.txt" (νέο, +2)');
    channel.push(owner(`approve SIS-1 ${short_code}`));
    await expect
      .poll(() => sentTexts().some((line) => line.includes("This answer is not taken here")), {
        timeout: 30_000,
      })
      .toBe(true);
    expect(await waitingIds()).toContain(approval_id);
    channel.push(owner("reject SIS-1"));
    await expect.poll(waitingIds, { timeout: 30_000 }).not.toContain(approval_id);
  });

  it("a yes from the owner's account is decided by the kernel, and the question is closed", async () => {
    const card = await makeCard(home);
    await cardOut(card);
    channel.push(owner(`approve SIS-1 ${card.short_code}`));
    await expect
      .poll(() => sentTexts().some((text) => text.includes(say("approval_allowed", "en"))), {
        interval: 20,
        timeout: 30_000,
      })
      .toBe(true);
    expect(await waitingIds()).not.toContain(card.approval_id);
  });

  it("an answer that the kernel refuses is told in plain words, and only the log has the code", async () => {
    const card = await makeCard(home);
    await cardOut(card);
    // The device of the file is known to the kernel, but the owner has not let it answer.
    const { invitation } = await home.owner.call("trust.device_pair", { acts_for_owner: false });
    const { device, device_token } = await home.system.call("trust.device_pair", {
      invitation: invitation?.code ?? "",
      name: "another device",
    });
    const stored = JSON.stringify({ device_id: device?.device_id, token: device_token });
    writeFileSync(deviceFileOf(home.home), stored, { mode: 0o600 });
    notes.length = 0;
    channel.push(owner(`approve SIS-1 ${card.short_code}`));
    await arrivals(3);
    const reply = sentTexts().at(-1) ?? "";
    expect(reply).toContain("This answer was not taken, so nothing was approved.");
    expect(reply).not.toContain("ERR_");
    expect(notes).toEqual([expect.stringMatching(/^ERR_/)]);
    expect(await waitingIds()).toContain(card.approval_id);
  });

  it("`diff` says until when the question waits, by the owner's clock", async () => {
    const card = await makeCard(home);
    await cardOut(card);
    const { questions } = await home.system.call("trust.approval_list", {});
    const until = Date.parse(questions[0]?.approval.expires_at_utc ?? "");
    channel.push(owner("diff SIS-1"));
    await arrivals(3);
    // Athens is two hours before UTC in winter, and the tests run in UTC.
    const local = new Date(until + 2 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");
    expect(sentTexts().at(-1)).toContain(`It waits until ${local}.`);
  });

  it("a wrong short code is refused, and the question stays open", async () => {
    const card = await makeCard(home);
    await cardOut(card);
    channel.push(owner("approve SIS-1 ZZZZ-ZZZZ"));
    await expect
      .poll(
        () =>
          sentTexts().some((text) =>
            text.includes(say("refused_code_tries", "en", { tries: "1" })),
          ),
        {
          interval: 20,
          timeout: 30_000,
        },
      )
      .toBe(true);
    expect(await waitingIds()).toContain(card.approval_id);
  });

  it("a wrong short code is refused with the count of wrong tries on that question, and the question stays open", async () => {
    const card = await makeCard(home);
    await cardOut(card);
    channel.push(owner("approve SIS-1 ZZZZ-ZZZZ"));
    await expect
      .poll(
        () =>
          sentTexts().some((text) =>
            text.includes(say("refused_code_tries", "en", { tries: "1" })),
          ),
        {
          interval: 20,
          timeout: 30_000,
        },
      )
      .toBe(true);
    channel.push(owner("approve SIS-1 YYYY-YYYY"));
    await expect
      .poll(
        () =>
          sentTexts().some((text) =>
            text.includes(say("refused_code_tries", "en", { tries: "2" })),
          ),
        {
          interval: 20,
          timeout: 30_000,
        },
      )
      .toBe(true);
    expect(await waitingIds()).toContain(card.approval_id);
  });

  it("a short code alone is never an answer", async () => {
    const card = await makeCard(home);
    await cardOut(card);
    channel.push(owner(card.short_code));
    await expect
      .poll(() => sentTexts().some((text) => text.includes(say("refused_short_only", "en"))), {
        interval: 20,
        timeout: 30_000,
      })
      .toBe(true);
    expect(await waitingIds()).toContain(card.approval_id);
  });

  it("an answer that arrives before its card was sent is refused", async () => {
    const card = await makeCard(home);
    await cardOut(card);
    channel.push(
      owner(`approve SIS-1 ${card.short_code}`, { received_at: "2026-12-25T06:00:00Z" }),
    );
    await expect
      .poll(() => sentTexts().some((text) => text.includes(say("refused_before_card", "en"))), {
        interval: 20,
        timeout: 30_000,
      })
      .toBe(true);
    expect(await waitingIds()).toContain(card.approval_id);
  });

  it("a quick yes is taken also when the clock of this computer is a minute and a half ahead of the phone's", async () => {
    const card = await makeCard(home);
    await cardOut(card);
    // The card was made at 07:00:00 by the clock of this computer. The time of the answer is the one of the server of WhatsApp.
    channel.push(
      owner(`approve SIS-1 ${card.short_code}`, { received_at: "2026-12-25T06:58:30Z" }),
    );
    await arrivals(3);
    expect(sentTexts().at(-1)).toContain(say("approval_allowed", "en"));
    expect(await waitingIds()).not.toContain(card.approval_id);
  });

  it("after five wrong codes no code of the chat counts for a while, not even the right one, and the owner hears it", async () => {
    const card = await makeCard(home);
    await cardOut(card);
    for (let tries = 1; tries <= 5; tries += 1) {
      channel.push(owner(`approve SIS-1 ZZZZ-ZZZ${tries}`));
      await arrivals(2 + tries);
      expect(sentTexts().at(-1)).toContain(
        say("refused_code_tries", "en", { tries: String(tries) }),
      );
    }
    channel.push(owner(`approve SIS-1 ${card.short_code}`));
    await arrivals(8);
    expect(sentTexts().at(-1)).toContain("There were too many wrong codes");
    expect(await waitingIds()).toContain(card.approval_id);
    // A no needs no code, so nobody who guesses can keep the owner from saying it.
    channel.push(owner("reject SIS-1 not now"));
    await arrivals(9);
    expect(sentTexts().at(-1)).toContain(say("approval_rejected", "en"));
  });

  it("a quoted message is refused as an answer", async () => {
    const card = await makeCard(home);
    await cardOut(card);
    channel.push(owner(`approve SIS-1 ${card.short_code}`, { reply_to: "WA-0" }));
    await expect
      .poll(() => sentTexts().some((text) => text.includes(say("refused_quote", "en"))), {
        interval: 20,
        timeout: 30_000,
      })
      .toBe(true);
    expect(await waitingIds()).toContain(card.approval_id);
  });

  it("an answer from another chat of the owner is refused as foreign, and the question stays open", async () => {
    const card = await makeCard(home);
    await cardOut(card);
    channel.push(owner(`approve SIS-1 ${card.short_code}`, { chat_id: OTHER_CHAT }));
    channel.push(owner(LOOK));
    await arrivals(4);
    expect(sentTexts().some((text) => text.includes(say("refused_foreign", "en")))).toBe(true);
    expect(sentTexts().some((text) => text.includes("ERR_DENIED"))).toBe(false);
    expect(await waitingIds()).toContain(card.approval_id);
  });

  it("a question whose time has passed is refused as closed", async () => {
    const card = await makeCard(home, "cp a b", 1_500);
    await cardOut(card);
    await expect
      .poll(async () => (await waitingIds()).includes(card.approval_id), {
        interval: 100,
        timeout: 30_000,
      })
      .toBe(false);
    channel.push(owner(`approve SIS-1 ${card.short_code}`));
    await expect
      .poll(() => sentTexts().some((text) => text.includes(say("refused_closed", "en"))), {
        interval: 20,
        timeout: 30_000,
      })
      .toBe(true);
  });

  it("a refused answer leaves the kernel's record as it was: the layer writes no decision of its own", async () => {
    const card = await makeCard(home);
    await cardOut(card);
    const before = await home.system.call("trust.approval_list", {});
    channel.push(owner("approve SIS-1 ZZZZ-ZZZZ"));
    await expect
      .poll(
        () =>
          sentTexts().some((text) =>
            text.includes(say("refused_code_tries", "en", { tries: "1" })),
          ),
        {
          interval: 20,
          timeout: 30_000,
        },
      )
      .toBe(true);
    const after = await home.system.call("trust.approval_list", {});
    expect(after).toEqual(before);
  });
});
