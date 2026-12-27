/**
 * A day of the WhatsApp path on a simulated clock, with a real kill (plan §13, R47, R49, R51, R52). Every reply goes through the kernel's
 * durable outbox. A send that went out is noted by the worker afterwards; a kill in between is recovered by asking the account. What the
 * account has is not sent again; what it has not is sent once more after the settle time; what it cannot say waits for the owner, and is never
 * sent again by the channel itself. The channel that is killed is a child process, so the kill is a real SIGKILL.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SimClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import type { GatewayEvent } from "../../src/core/gateway.ts";
import { enqueueReply, replyKey, waitingRows } from "../../src/core/outbox.ts";
import { QUESTIONS } from "../../src/core/questions.ts";
import type { OutboundMessage } from "../../src/core/types.ts";
import type { RawMessage } from "../../src/whatsapp/socket.ts";
import { type DayChannel, startDay } from "../support/day-channel.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { FakeSocket } from "./fake-socket.ts";

const CHILD = fileURLToPath(new URL("../support/day-channel.ts", import.meta.url));
const OWNER_CHAT = "15555550100";
const OWNER_JID = `${OWNER_CHAT}@s.whatsapp.net`;
const START = "2026-12-25T07:00:00Z";
const START_SECONDS = Math.floor(Date.parse(START) / 1000);
const ANSWER = "Η απάντηση της μέρας";

/** Everything that the plugin wrote in this file: the lines of the child and the events of the channels. The last test reads it. */
const written: string[] = [];

let home: TestHome;
let clock: SimClock;
let events: GatewayEvent[];
let accountFile: string;
let open: DayChannel | undefined;

beforeEach(async () => {
  home = await openHome();
  clock = new SimClock(START);
  events = [];
  accountFile = join(home.home, "account.jsonl");
});
afterEach(async () => {
  await open?.close();
  open = undefined;
  await home.close();
});

const note = (event: GatewayEvent): void => {
  events.push(event);
  written.push(JSON.stringify(event));
};

/** The IDs that the account has, as the account file keeps them. */
const accountIds = (): string[] =>
  existsSync(accountFile)
    ? readFileSync(accountFile, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => (JSON.parse(line) as { id: string }).id)
    : [];

const reply = (key: string, text: string): OutboundMessage => ({
  channel: "whatsapp",
  chat_id: OWNER_CHAT,
  parts: [`${REPLY_PREFIX}${text}`],
  idempotency_key: replyKey(key),
});

/** A message that the owner writes to the account, as the library gives it. */
const fromOwner = (id: string, text: string): RawMessage =>
  ({
    key: { remoteJid: OWNER_JID, id, fromMe: false },
    messageTimestamp: START_SECONDS,
    message: { conversation: text },
  }) as RawMessage;

async function pendingReplies(): Promise<number> {
  return (await waitingRows(home.system, "gateway/whatsapp")).length;
}

describe("a day", () => {
  it("a kill between a send and its note: the account is asked after the restart, the message is found there, and it is not sent again", async () => {
    const mark = join(home.home, "held.txt");
    await enqueueReply(home.system, reply("day-kill", ANSWER), clock);
    const child = spawn(process.execPath, [CHILD], {
      env: { ...process.env, APP_HOME: home.home, ACCOUNT_FILE: accountFile, HOLD_MARK: mark },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = collect(child);
    await expect.poll(() => existsSync(mark), { interval: 20, timeout: 30_000 }).toBe(true);
    // The send went out, and the worker has not noted it: the row still waits.
    expect(accountIds()).toHaveLength(1);
    expect(await pendingReplies()).toBe(1);
    await killed(child);
    expect(await pendingReplies()).toBe(1);

    const socket = new FakeSocket({ file: accountFile });
    open = await startDay({ appHome: home.home, socket, clock, note });
    await expect.poll(() => pendingReplies(), { interval: 20, timeout: 30_000 }).toBe(0);
    expect(socket.looked).toHaveLength(1);
    expect(socket.sent).toEqual([]);
    expect(accountIds()).toHaveLength(1);
    written.push(...(await out));
  });

  it("a send that the account refuses is sent once more, after the settle time has passed on the simulated clock, and only once", async () => {
    const socket = new FakeSocket({ file: accountFile });
    open = await startDay({ appHome: home.home, socket, clock, note });
    socket.refuseNext = true;
    await enqueueReply(home.system, reply("day-refused", ANSWER), clock);
    await expect
      .poll(
        () => {
          clock.advance(10_000);
          return socket.sent.length;
        },
        { interval: 20, timeout: 30_000 },
      )
      .toBe(1);
    await expect.poll(() => pendingReplies(), { interval: 20, timeout: 30_000 }).toBe(0);
    expect(accountIds()).toHaveLength(1);
  });

  it("an uncertain send, which the account cannot say about, is not sent again while the account cannot say; the owner is asked, and once the account can say, the message goes out once", async () => {
    const socket = new FakeSocket({ file: accountFile });
    socket.down = true;
    open = await startDay({ appHome: home.home, socket, clock, note });
    await enqueueReply(home.system, reply("day-uncertain", ANSWER), clock);
    await expect
      .poll(async () => (await waitingRows(home.system, QUESTIONS)).length, {
        interval: 20,
        timeout: 30_000,
      })
      .toBe(1);
    const [question] = await waitingRows(home.system, QUESTIONS);
    expect(question?.payload).toMatchObject({ reason: "unsure_delivery" });
    expect(socket.attempts).toHaveLength(1);
    // Three more looks of the worker go by while the account cannot say: no second attempt, nothing sent.
    const looks = socket.looked.length;
    clock.advance(3_600_000);
    await expect
      .poll(() => socket.looked.length, { interval: 20, timeout: 30_000 })
      .toBeGreaterThanOrEqual(looks + 3);
    expect(socket.attempts).toHaveLength(1);
    expect(socket.sent).toEqual([]);
    expect(await pendingReplies()).toBe(1);
    // The account can say again: it does not have the message, so the message goes out once, after the settle time.
    socket.down = false;
    await expect
      .poll(
        () => {
          clock.advance(10_000);
          return socket.sent.length;
        },
        { interval: 20, timeout: 30_000 },
      )
      .toBe(1);
    await expect.poll(() => pendingReplies(), { interval: 20, timeout: 30_000 }).toBe(0);
    expect(accountIds()).toHaveLength(1);
  });

  it("a message that comes twice is answered once; a sleep and a clock that jumps back send nothing twice", async () => {
    const socket = new FakeSocket({ file: accountFile });
    open = await startDay({ appHome: home.home, socket, clock, note });
    const answers = (): string[] => socket.sent.map((entry) => JSON.stringify(entry.content));
    socket.receive(fromOwner("IN-1", "γεια"));
    socket.receive(fromOwner("IN-1", "γεια"));
    await expect.poll(() => answers().length, { interval: 20, timeout: 30_000 }).toBe(1);
    socket.receive(fromOwner("IN-2", "δεύτερο"));
    await expect.poll(() => answers().length, { interval: 20, timeout: 30_000 }).toBe(2);
    // The sleep: eight hours pass. Then the clock jumps back by one hour.
    clock.advance(8 * 3_600_000);
    clock.set("2026-12-25T13:00:00Z");
    socket.receive(fromOwner("IN-3", "τρίτο"));
    await expect.poll(() => answers().length, { interval: 20, timeout: 30_000 }).toBe(3);
    const texts = answers().map((text) => text.match(/(γεια|δεύτερο|τρίτο)/u)?.[1]);
    expect(texts, answers().join("\n")).toEqual(["γεια", "δεύτερο", "τρίτο"]);
    expect(socket.sent).toHaveLength(3);
  });

  it("the logs of the plugin hold no message text and no number of a person: every line that was written is looked at", async () => {
    const lines = written.join("\n");
    expect(lines).not.toBe("");
    for (const secret of [ANSWER, "γεια", "δεύτερο", "τρίτο", "answer to", OWNER_CHAT, OWNER_JID]) {
      expect(lines.includes(secret), secret).toBe(false);
    }
    // The folder of the plugin, as the day left it.
    const folder = join(home.home, "gateways", "whatsapp");
    for (const name of existsSync(folder) ? readdirSync(folder) : []) {
      const text = readFileSync(join(folder, name), "utf8");
      expect(text.includes(OWNER_CHAT), name).toBe(false);
    }
  });
});

/** Collects what a child writes, so that the logs of the child can be looked at. */
function collect(child: ChildProcess): Promise<string[]> {
  const lines: string[] = [];
  child.stdout?.on("data", (chunk: Buffer) => lines.push(chunk.toString("utf8")));
  child.stderr?.on("data", (chunk: Buffer) => lines.push(chunk.toString("utf8")));
  return new Promise((resolve) => {
    child.once("exit", () => resolve(lines));
  });
}

/** Kills a child with SIGKILL, and waits until it has gone. */
function killed(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    child.once("exit", () => resolve());
    child.kill("SIGKILL");
  });
}
