/**
 * What the owner's chat answers when the words are nearly right (plan §13, function 3; H15): a yes that names no card, a card with other words, a
 * command that is not written whole, and a task that comes while another one works. In each case the owner hears at once what to send, nothing is
 * decided, and no task begins with words that were meant for a card. The kernel and the channel are real.
 */
import { SimClock } from "@harness/cron";
import { BRAND } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AnswerRequest } from "../../src/core/gateway.ts";
import { startWhatsapp, type WhatsAppChannel } from "../../src/whatsapp/channel.ts";
import { allowApprovals } from "../../src/whatsapp/device.ts";
import { say } from "../../src/whatsapp/words.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { playedTransport } from "../support/played-transport.ts";
import { type MadeCard, makeCard } from "./cards.ts";
import { setWhatsApp } from "./support.ts";

const ASSISTANT = "15555550199";
const OWNER = "15555550100@s.whatsapp.net";
const RULES = {
  allowed_senders: ["+1 555 555 0100"],
  groups_enabled: false,
  allowed_groups: [] as string[],
  mention: "@assistant",
  max_replies_per_minute: 500,
};

let home: TestHome;
let channel: FakeChannel;
let running: WhatsAppChannel | undefined;
let seq = 0;
/** The words of the tasks that have begun, in their order. */
let begun: string[] = [];
/** stands in: the run of a task, which the program makes. A test holds it as long as it wants. */
let work: (request: AnswerRequest) => Promise<string>;

beforeEach(async () => {
  home = await openHome();
  channel = await startFakeChannel();
  seq = 0;
  begun = [];
  work = async ({ text }) => `done: ${text}`;
  await setWhatsApp(home.owner, true);
  await allowApprovals(home.owner, home.system, home.home);
  running = await startWhatsapp({
    kernel: home.system,
    appHome: home.home,
    env: { APP_GATEWAY_MODE: "mock" },
    clock: new SimClock("2026-12-25T07:00:00Z"),
    url: channel.url,
    transport: playedTransport(channel.url),
    account: ASSISTANT,
    ownerChat: OWNER,
    rules: RULES,
    projects: async () => [{ project_id: "harness", name: "harness" }],
    answer: (request) => {
      begun.push(request.text);
      return work(request);
    },
    note: () => undefined,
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

const texts = (): string[] => channel.arrived().map((item) => item.text);

/** One message of the owner, and the answer to it: the first one that comes after it. */
async function ask(text: string): Promise<string> {
  const before = channel.arrived().length;
  send(text);
  await expect
    .poll(() => channel.arrived().length, { interval: 20, timeout: 30_000 })
    .toBeGreaterThan(before);
  return texts()[before] ?? "";
}

function send(text: string): void {
  seq += 1;
  channel.push({
    ...{ channel: "whatsapp", account: ASSISTANT, message_id: `WA-${seq}` },
    ...{ sender_id: OWNER, chat_id: OWNER, chat_kind: "private", kind: "text", text },
    received_at: "2026-12-25T07:00:00Z",
  });
}

const waitingIds = async (): Promise<string[]> =>
  (await home.system.call("trust.approval_list", {})).questions.map(
    ({ approval }) => approval.approval_id,
  );

/** The card of a question is in the chat. */
async function cardOut({ short_code }: Pick<MadeCard, "short_code">): Promise<void> {
  await expect
    .poll(() => texts().some((text) => text.includes(short_code)), {
      interval: 20,
      timeout: 30_000,
    })
    .toBe(true);
}

describe("words that are nearly an answer", () => {
  it("a yes or a no that names no card decides nothing and begins no task while a question waits: the card is said again", async () => {
    const card = await makeCard(home);
    await cardOut(card);
    for (const [text, language] of [
      ["ναι", "el"],
      ["Ναι, προχώρα!", "el"],
      ["όχι", "el"],
      ["ok", "en"],
      ["yes please", "en"],
    ] as const) {
      const answer = await ask(text);
      expect(answer, text).toContain(say("card_bare", language));
      expect(answer, text).toContain(`approve SIS-1 ${card.short_code}`);
    }
    // A sign alone is a yes to nothing either, and it has no language.
    expect(await ask("👍")).toContain(say("card_bare", "both"));
    expect(begun).toEqual([]);
    expect(await waitingIds()).toEqual([card.approval_id]);
  });

  it("a question that is answered at the computer is said again with its command there", async () => {
    const push = await makeCard(home, "git push origin main");
    await cardOut(push);
    const answer = await ask("ναι");
    expect(answer).toContain(`${BRAND.command} approve ${push.short_code}`);
    expect(answer).not.toContain("approve SIS-1");
  });

  it("while nothing waits the same words go on with the talk, and a longer text is a task in any case", async () => {
    expect(await ask("ναι")).toContain("done: ναι");
    const card = await makeCard(home);
    await cardOut(card);
    expect(await ask("ναι και πρόσθεσε μετά και ένα τεστ")).toContain("done: ναι και πρόσθεσε");
    expect(begun).toEqual(["ναι", "ναι και πρόσθεσε μετά και ένα τεστ"]);
  });

  it("a card with words that are no command is told how it is answered, a closed one is called closed, and one that is not there is a task", async () => {
    const card = await makeCard(home);
    await cardOut(card);
    for (const text of ["SIS-1 ναι", "ναι SIS-1", "SIS-1"]) {
      const answer = await ask(text);
      expect(answer, text).toContain(`approve SIS-1 ${card.short_code}`);
      expect(await waitingIds(), text).toEqual([card.approval_id]);
    }
    expect(await ask("SIS-7 is the ticket: repair it")).toContain("done: SIS-7");
    // The other form of the Greek verb is the same command.
    expect(await ask(`έγκρινε SIS-1 ${card.short_code}`)).toContain(say("approval_allowed", "el"));
    expect(await ask("SIS-1 ναι")).toContain(say("refused_closed", "el"));
    expect(begun).toEqual(["SIS-7 is the ticket: repair it"]);
  });

  it("a command that is not written whole is told how it is written and what it does", async () => {
    expect(await ask("/voice loud")).toContain("`/voice auto|text|audio`");
    expect(await ask("/λείπω")).toContain("`/λείπω ναι|όχι`");
    expect(await ask("/subscribe")).toContain(say("help_subscribe", "en"));
    expect(await ask("/wave")).toBe(`🤖 ${say("unknown_command", "en")}`);
  });

  it("the commands of the memory and of the voice have Greek names", async () => {
    expect(await ask("/φωνή text")).toContain("κείμενο");
    expect(await ask("/βρες το ωράριο")).toContain(say("not_built", "el"));
    expect(await ask("/κράτησε ανοίγει στις 9")).toContain(say("not_built", "el"));
  });

  it("a no to a reminder that was offered drops it, and a later yes keeps nothing", async () => {
    expect(await ask("Θύμισέ μου αύριο στις 9 να πάρω τον Γιάννη")).toContain("Γιάννη");
    expect(await ask("όχι")).toContain(say("reminder_dropped", "el"));
    expect(await ask("ναι")).toContain("done: ναι");
    expect((await home.system.call("cron.list", { limit: 10 })).items).toEqual([]);
  });
});

describe("a task that comes while another one works", () => {
  it("hears once that it waits its turn, and then both are answered in their order", async () => {
    let finish = (): void => undefined;
    const held = new Promise<void>((done) => {
      finish = done;
    });
    work = async ({ text }) => {
      if (text === "the first") await held;
      return `done: ${text}`;
    };
    send("the first");
    await expect.poll(() => begun, { interval: 20, timeout: 30_000 }).toEqual(["the first"]);
    expect(await ask("the second")).toContain(say("task_waits", "en"));
    // One word is enough for all that wait.
    send("the third");
    expect(await ask("/models")).toContain(say("no_models", "en"));
    finish();
    await expect
      .poll(() => texts().filter((text) => text.includes("done: ")), {
        interval: 20,
        timeout: 30_000,
      })
      .toEqual(["🤖 done: the first", "🤖 done: the second", "🤖 done: the third"]);
    expect(texts().filter((text) => text.includes(say("task_waits", "en")))).toHaveLength(1);
  });

  it("hears which question has to be answered first, when the work before it waits for the owner", async () => {
    let finish = (): void => undefined;
    const held = new Promise<void>((done) => {
      finish = done;
    });
    work = async ({ text }) => {
      if (text === "πρώτο") await held;
      return `done: ${text}`;
    };
    send("πρώτο");
    await expect.poll(() => begun, { interval: 20, timeout: 30_000 }).toEqual(["πρώτο"]);
    const card = await makeCard(home);
    await cardOut(card);
    const answer = await ask("δεύτερο");
    expect(answer).toContain(say("task_waits", "el"));
    expect(answer).toContain(`approve SIS-1 ${card.short_code}`);
    finish();
    await expect
      .poll(() => texts().some((text) => text.includes("done: δεύτερο")), {
        interval: 20,
        timeout: 30_000,
      })
      .toBe(true);
  });
});
