/**
 * The daily digest of the changes that the gate decided alone (plan §13 function 3, R3). A Ring 2A change that the gate decides by itself
 * has no card: it is a line of the owner's morning message, once, in the language of the owner's chat. The changes come from the real
 * kernel (proposed and gated by `Changes`); the channel is the real one, on a simulated clock. The kernel stamps its changes with the real
 * time, so the simulated day starts after it, and the morning comes at 07:00 in the owner's zone.
 */
import { Scheduler, SimClock, type Worker, type Worktrees } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { startWhatsapp, type WhatsAppChannel } from "../../gateways/src/whatsapp/channel.ts";
import { localDayOf, morningAt } from "../../gateways/src/whatsapp/morning.ts";
import { subscribeAlerts } from "../../gateways/src/whatsapp/subscription.ts";
import { say } from "../../gateways/src/whatsapp/words.ts";
import { type FakeChannel, startFakeChannel } from "../../gateways/test/support/fake-channel.ts";
import { playedTransport } from "../../gateways/test/support/played-transport.ts";
import { setWhatsApp } from "../../gateways/test/whatsapp/support.ts";
import { reviewPort } from "../src/gateway/review.ts";
import { projectId } from "../src/work/project.ts";
import { Changes, ruleOf } from "./support/changes.ts";
import { useSealedKernel } from "./support/sealed-kernel.ts";
import { Workshop } from "./support/workshop.ts";

const ZONE = "Europe/Athens";
const ASSISTANT = "15555550199";
const OWNER_NUMBER = "15555550100";
const OWNER_ID = `${OWNER_NUMBER}@s.whatsapp.net`;
const RULES = {
  allowed_senders: ["+1 555 555 0100"],
  groups_enabled: false,
  allowed_groups: [] as string[],
  mention: "@assistant",
  max_replies_per_minute: 500,
};
const CORE_ANSWER = "core answer";
const ARTIFACT = "skill.digest-probe";
const OWN_ARTIFACT = "skill.owner-probe";

let shop: Workshop;
let channel: FakeChannel;
let running: WhatsAppChannel | undefined;
let clock: SimClock;
let seq = 0;

/**
 * The simulated day is today in the owner's zone: the channel starts at 06:00 and the morning is at 07:00. The kernel stamps its changes with
 * the real time, so the moment at which the digest is read is never before the real now.
 */
const DAY = localDayOf(Date.now(), ZONE);
const SIX = new Date(morningAt(DAY, ZONE) - 3_600_000);
const SEVEN = morningAt(DAY, ZONE);
/** A moment after the morning, and after the real time that the kernel stamped the changes with. */
const afterMorning = (): string =>
  new Date(Math.max(SEVEN + 60_000, Date.now() + 60_000)).toISOString();

beforeEach(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  channel = await startFakeChannel();
  await setWhatsApp(shop.at.owner, true);
  clock = new SimClock(SIX.toISOString());
  seq = 0;
});
afterEach(async () => {
  await running?.close();
  running = undefined;
  await channel.close();
  await shop.close();
});

/** The channel of the owner, with the review of the kernel. A restart is the same call again, on the same home. */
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
    // stands in: the core's answer to a free text; these tests check the digest only.
    answer: async () => CORE_ANSWER,
    projects: async () => [{ project_id: projectId(shop.root), name: "harness" }],
    note: () => undefined,
    pauseMs: 20,
    timezone: ZONE,
    subscriptions: { destinations: [OWNER_NUMBER], max_days: 30 },
    review: reviewPort(shop.at.system, shop.at.home),
  });
}

async function stop(): Promise<void> {
  await running?.close();
  running = undefined;
}

/** What the owner has been sent, one text each, in order. */
const sent = (): string[] => channel.arrived().map((delivery) => delivery.text);

/** The owner says a text in the owner's own chat. */
function ownerSays(text: string): void {
  seq += 1;
  channel.push({
    channel: "whatsapp",
    account: ASSISTANT,
    message_id: `WA-digest-${seq}`,
    sender_id: OWNER_ID,
    chat_id: OWNER_ID,
    chat_kind: "private",
    kind: "text",
    text,
    received_at: clock.now().toISOString(),
  });
}

/** Every message of the morning, in English or in Greek: the one whose first words are the head of the digest. */
const morningHeads = (): string[] =>
  sent().filter(
    (text) => text.includes(say("digest_head", "en")) || text.includes(say("digest_head", "el")),
  );

/** The alert destination and its time zone, so that the digest is due after 07:00 in the owner's zone. */
function subscribe(): void {
  subscribeAlerts(shop.at.home, OWNER_NUMBER, new Date(SEVEN + 30 * 86_400_000).toISOString());
}

/** The scheduler of cron on the kernel of the workshop. stands in: a briefing starts no worker and no project copy. */
function scheduler(): Scheduler {
  // stands in: a briefing starts no worker, so a start here is a failure of the test.
  const noWorker: Worker = {
    start: () => {
      throw new Error("a briefing starts no worker");
    },
  };
  // stands in: a briefing needs no project copy, so an open here is a failure of the test.
  const noCopy = {
    open: () => Promise.reject(new Error("a briefing needs no project copy")),
    close: () => Promise.resolve(null),
    pathOf: (name: string) => name,
  } as unknown as Worktrees;
  return new Scheduler({
    call: shop.at.system.call.bind(shop.at.system),
    clock,
    worker: noWorker,
    worktrees: noCopy,
    // stands in: a briefing holds no room for a task, so the list of running tasks is empty.
    room: async () => [],
    onNotice: () => undefined,
  });
}

describe("the daily digest (function 3)", () => {
  it("a change that the gate decided alone is one line of the morning message, and no second copy comes after a restart", async () => {
    const changes = await Changes.in(shop);
    await changes.propose("cand-digest-auto", ARTIFACT, ruleOf("a line the gate decides"));
    await changes.decide("cand-digest-auto", "accept", "automatic");
    subscribe();
    await start();
    // Before the morning there is no digest, even though the change is there.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(morningHeads()).toEqual([]);
    clock.set(afterMorning());
    await expect.poll(() => morningHeads().length, { timeout: 60_000 }).toBe(1);
    const [head] = morningHeads();
    expect(head).toContain(ARTIFACT);
    // The same morning, a restart and more passes: the change is not told again.
    await stop();
    await start();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(morningHeads()).toHaveLength(1);
  });

  it("says what came into use and what was taken back by itself, and why, in the words of a person", async () => {
    // The kernel moves a change past the gate alone only with a sealed Ring 0 and the owner's switch.
    await shop.close();
    // It is taken away after the hooks have closed the workshop.
    onTestFinished(useSealedKernel());
    shop = await Workshop.open({ keepsSecrets: true });
    await setWhatsApp(shop.at.owner, true);
    const changes = await Changes.in(shop);
    await shop.at.owner.call("guards.set_autopromote", { enabled: true });
    await changes.tried(
      "cand-in-use",
      ARTIFACT,
      ruleOf("a line that helps"),
      undefined,
      "automatic",
    );
    await changes.failed("cand-back", OWN_ARTIFACT, ruleOf("a line that cannot choose"));
    expect((await changes.story("cand-in-use")).status).toBe("promoted");
    expect((await changes.story("cand-back")).status).toBe("rolled_back");
    subscribe();
    await start();
    clock.set(afterMorning());
    await expect.poll(() => morningHeads().length, { timeout: 60_000 }).toBe(1);
    const lines = (morningHeads()[0] ?? "").split("\n");
    const about = (artifact: string) => lines.filter((line) => line.includes(artifact));
    expect(about(ARTIFACT)).toHaveLength(1);
    expect(about(ARTIFACT)[0]).toBe(`In use, decided alone, no card: Ring 2A, skill, ${ARTIFACT}.`);
    expect(about(OWN_ARTIFACT)).toHaveLength(1);
    expect(about(OWN_ARTIFACT)[0]).toContain(say("digest_why_choice", "en"));
  });

  it("a change that the owner decides is no line of the digest", async () => {
    const changes = await Changes.in(shop);
    await changes.propose("cand-digest-owner", OWN_ARTIFACT, ruleOf("a line the owner decides"));
    await changes.decide("cand-digest-owner", "accept", "owner");
    subscribe();
    await start();
    clock.set(afterMorning());
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(morningHeads()).toEqual([]);
  });

  it("without a subscription the digest is not sent, and nothing is written for it", async () => {
    const changes = await Changes.in(shop);
    await changes.propose("cand-digest-nosub", ARTIFACT, ruleOf("a line with no subscription"));
    await changes.decide("cand-digest-nosub", "accept", "automatic");
    await start();
    clock.set(afterMorning());
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(morningHeads()).toEqual([]);
  });

  it("a morning with nothing changed has no message", async () => {
    subscribe();
    await start();
    clock.set(afterMorning());
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(morningHeads()).toEqual([]);
  });

  it("the digest is in Greek when the owner's last words were Greek", async () => {
    const changes = await Changes.in(shop);
    await changes.propose(
      "cand-digest-greek",
      ARTIFACT,
      ruleOf("μια γραμμή που αποφασίζει η πύλη"),
    );
    await changes.decide("cand-digest-greek", "accept", "automatic");
    subscribe();
    await start();
    ownerSays("καλημέρα, τι νέο έχουμε;");
    await expect.poll(() => sent().filter((text) => text.includes(CORE_ANSWER)).length).toBe(1);
    clock.set(afterMorning());
    await expect.poll(() => morningHeads().length, { timeout: 60_000 }).toBe(1);
    expect(morningHeads()[0]).toContain(say("digest_head", "el"));
  });
  it("with a kept briefing, the digest is in the same message as the briefing, and no second message comes", async () => {
    const changes = await Changes.in(shop);
    await changes.propose("cand-digest-briefing", ARTIFACT, ruleOf("a line the gate decides"));
    await changes.decide("cand-digest-briefing", "accept", "automatic");
    subscribe();
    await start();
    clock.set(afterMorning());
    ownerSays("/briefing 08:00");
    await expect
      .poll(() => sent().some((text) => text.includes("Say yes here to keep it.")), {
        timeout: 8_000,
      })
      .toBe(true);
    ownerSays("yes");
    await expect
      .poll(() => sent().some((text) => text.includes("Kept: a briefing every day at 08:00.")), {
        timeout: 8_000,
      })
      .toBe(true);
    // The briefing's job is the clock: its moment is the next 08:00 after now, and the scheduler runs it then.
    const page = (await shop.at.system.call("cron.list", {
      limit: 100,
      cursor: null,
    })) as unknown as {
      items: Array<{ name: string; next_run_utc: string | null }>;
    };
    const job = page.items.find((item) => item.name === "briefing");
    expect(job?.next_run_utc).toBeTruthy();
    clock.set(new Date(Date.parse(job?.next_run_utc ?? "") + 1_000).toISOString());
    const cron = scheduler();
    expect(await cron.tick()).toBe("working");
    await cron.settled();
    const briefings = (): number =>
      sent().filter((text) => text.includes(say("briefing_head", "en"))).length;
    await expect.poll(briefings, { timeout: 60_000 }).toBe(1);
    const [message] = sent().filter((text) => text.includes(say("briefing_head", "en")));
    // The digest and the briefing are one message: the change is in it, and no second morning message comes.
    expect(message).toContain(ARTIFACT);
    expect(message).toContain(say("digest_head", "en"));
    expect(morningHeads()).toHaveLength(1);
    // An hour later and more passes: the briefing is not told again, the next one is due tomorrow.
    clock.sleep(3_600_000);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(briefings()).toBe(1);
    expect(morningHeads()).toHaveLength(1);
  });
});
