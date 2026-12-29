/**
 * `/screenshot` from the owner's chat (plan §13 function 6, H15 `whatsapp.allow_screenshots`, D241): off until the owner allows it, only to the
 * owner's own chat, and nothing of the picture stays. Real kernel, real channel and real transport of the tests.
 * stands in: the browser that draws the page of this program. `packages/cli/test/gateway-screen.test.ts` has the real one.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { SimClock } from "@harness/cron";
import { BRAND } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import { GatewayError } from "../../src/core/errors.ts";
import { startWhatsapp, type WhatsAppChannel } from "../../src/whatsapp/channel.ts";
import { type ScreenPort, screenText } from "../../src/whatsapp/screen.ts";
import { say } from "../../src/whatsapp/words.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { playedTransport } from "../support/played-transport.ts";
import { setWhatsApp } from "./support.ts";

const ASSISTANT = "15555550199";
const OWNER = "15555550100";
const OWNER_ID = `${OWNER}@s.whatsapp.net`;
const FRIEND_ID = "15555550101@s.whatsapp.net";
const COMMAND = { command: `${BRAND.command} gateway whatsapp allow-screenshots` };
/** Signs that stand nowhere else, so that a copy of the picture on the disk is found. */
const BYTES = new Uint8Array(Buffer.from("\x89PNG the-picture-of-the-owner"));

let home: TestHome;
let channel: FakeChannel;
let running: WhatsAppChannel | undefined;
let isAllowed: boolean;
let taken: string[];
let whileDrawn: () => void;
const noted: string[] = [];

// stands in: the browser that draws the page, so that a test can say what happens while it draws.
const recorder: ScreenPort = {
  isAllowed: () => isAllowed,
  take: async (language) => {
    taken.push(language);
    whileDrawn();
    return { bytes: BYTES, mimetype: "image/png" };
  },
};

async function starts(screen: ScreenPort | null = recorder): Promise<void> {
  running = await startWhatsapp({
    ...{ kernel: home.system, appHome: home.home, env: { APP_GATEWAY_MODE: "mock" } },
    clock: new SimClock("2026-12-25T10:00:00Z"),
    ...{ url: channel.url, transport: playedTransport(channel.url) },
    ...{ account: ASSISTANT, ownerChat: OWNER_ID },
    rules: {
      allowed_senders: ["+1 555 555 0100", "+1 555 555 0101"],
      ...{ groups_enabled: false, allowed_groups: [], mention: "@assistant" },
      max_replies_per_minute: 500,
    },
    answer: async () => "a task was answered",
    projects: async () => [{ project_id: "harness", name: "harness" }],
    note: ({ what, code }) => noted.push(`${what} ${code}`),
    pauseMs: 20,
    ...(screen === null ? {} : { screen }),
  });
}

beforeEach(async () => {
  home = await openHome();
  channel = await startFakeChannel();
  await setWhatsApp(home.owner, true);
  [isAllowed, taken, whileDrawn] = [true, [], () => undefined];
  noted.length = 0;
});
afterEach(async () => {
  await running?.close();
  running = undefined;
  await channel.close();
  await home.close();
});

function push(text: string, sender = OWNER_ID, message_id = `WA-${text}-${sender}`): void {
  channel.push({
    ...{ channel: "whatsapp", account: ASSISTANT, message_id },
    ...{ sender_id: sender, chat_id: sender, chat_kind: "private", kind: "text", text },
    received_at: "2026-12-25T10:00:00Z",
  });
}
const texts = () => channel.arrived().map(({ text }) => text);
const hears = (words: string) =>
  expect.poll(texts, { timeout: 10_000 }).toContain(`${REPLY_PREFIX}${words}`);

function filesIn(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return filesIn(path);
    return entry.isFile() ? [path] : [];
  });
}

describe("a picture of the program's own page", () => {
  it("is not taken until the owner allows it at the computer, and the answer says how", async () => {
    isAllowed = false;
    await starts();
    push("/screenshot");
    await hears(say("screenshot_off", "en", COMMAND));
    push("/οθόνη");
    await hears(say("screenshot_off", "el", COMMAND));
    expect(taken).toEqual([]);
    expect(channel.pictures()).toEqual([]);
  });

  it("is not taken by a channel that has nobody to draw it", async () => {
    await starts(null);
    push("/screenshot");
    await hears(say("screenshot_off", "en", COMMAND));
    expect(channel.pictures()).toEqual([]);
  });

  it("goes to the owner's chat, with words that say what is hidden, and in the language of the message", async () => {
    await starts();
    push("/screenshot");
    await hears(say("screenshot_sent", "en"));
    push("/οθόνη");
    await hears(say("screenshot_sent", "el"));
    const [first, second] = channel.pictures();
    expect(first).toMatchObject({
      ...{ chat_id: OWNER, mimetype: "image/png" },
      caption: `${REPLY_PREFIX}${say("screenshot_caption", "en")}`,
    });
    expect(Buffer.from(first?.bytes ?? [])).toEqual(Buffer.from(BYTES));
    expect(second?.caption).toBe(`${REPLY_PREFIX}${say("screenshot_caption", "el")}`);
    expect(taken).toEqual(["en", "el"]);
  });

  it("is for nobody else, also when the other sender may write here", async () => {
    await starts();
    push("/screenshot", FRIEND_ID);
    await hears(say("refused_owner_only", "en"));
    expect(taken).toEqual([]);
    expect(channel.pictures()).toEqual([]);
  });

  it("is thrown away when the owner takes the word back while it is drawn", async () => {
    whileDrawn = () => {
      isAllowed = false;
    };
    await starts();
    push("/screenshot");
    await hears(say("screenshot_off", "en", COMMAND));
    expect(taken).toEqual(["en"]);
    expect(channel.pictures()).toEqual([]);
  });

  it("comes once for a message that comes twice", async () => {
    await starts();
    push("/screenshot", OWNER_ID, "WA-TWICE");
    await hears(say("screenshot_sent", "en"));
    push("/screenshot", OWNER_ID, "WA-TWICE");
    push("/models");
    await hears(say("no_models", "en"));
    expect(channel.pictures()).toHaveLength(1);
  });

  it("comes once also when the program was killed between the picture and the answer about it", async () => {
    const transport = playedTransport(channel.url);
    const request = {
      ...{ screen: recorder, transport, channel: "whatsapp", ownerChat: OWNER, key: "p-1" },
      note: () => undefined,
    };
    expect(await screenText(request, "en")).toBe(say("screenshot_sent", "en"));
    // After the start the message is answered again, under the same key.
    expect(await screenText(request, "en")).toBe(say("screenshot_sent", "en"));
    expect(channel.pictures()).toHaveLength(1);
    expect(taken).toEqual(["en"]);
  });

  it("says what became of it when the channel refuses it or gives no answer", async () => {
    await starts();
    channel.nextPicture("refused");
    push("/screenshot");
    await hears(say("screenshot_failed", "en"));
    expect(channel.pictures()).toEqual([]);
    channel.nextPicture("answer-lost");
    push("/οθόνη");
    await hears(say("screenshot_unsure", "el"));
  });

  it("says that the browser is missing, or that it did not work, and the note has no word of the page", async () => {
    let problem: Error = new GatewayError("ERR_NO_BROWSER", "nothing here can draw");
    // stands in: a browser that is missing, or that fails in the middle of its work.
    await starts({ isAllowed: () => true, take: () => Promise.reject(problem) });
    push("/screenshot");
    await hears(say("screenshot_no_browser", "en"));
    problem = new Error("the goal is: buy a ring");
    push("/οθόνη");
    await hears(say("screenshot_failed", "el"));
    expect(noted).toEqual(["answer_failed ERR_NO_BROWSER", "answer_failed ERR_SCREEN"]);
    expect(texts().join("\n")).not.toContain("ring");
  });

  it("leaves nothing of itself in the home of the program", async () => {
    await starts();
    push("/screenshot");
    await hears(say("screenshot_sent", "en"));
    await running?.close();
    const files = filesIn(home.home).filter((path) => statSync(path).size > 0);
    expect(files.length).toBeGreaterThan(0);
    const forms = [Buffer.from(BYTES), Buffer.from(Buffer.from(BYTES).toString("base64"))];
    for (const path of files)
      for (const form of forms) expect(readFileSync(path).includes(form), path).toBe(false);
  });
});
