/**
 * What a person can write, in the ugliest forms that the shape of a message allows: none of them may be refused when it is written down, for
 * a message that cannot be written down is brought again and again, and nothing behind it is read. The kernel and its outbox are real.
 */
import { SimClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startWhatsapp, type WhatsAppChannel } from "../../src/whatsapp/channel.ts";
import { TRAITS } from "../../src/whatsapp/outgoing.ts";
import { SocketTransport } from "../../src/whatsapp/socket.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { FakeSocket } from "./fake-socket.ts";
import { setWhatsApp } from "./support.ts";

const ACCOUNT = "15555550199";
const OWNER = "15555550100@s.whatsapp.net";
const STRANGER = "15555550177@s.whatsapp.net";
const HASH = "ab".repeat(32);

const TEXTS = [
  "\u0000",
  "a\u0000b\u001b[2J",
  "\uffff\ufdd0\ufeff",
  "\u202eolleh\u2066",
  "\\u0000 \\ud800",
  '{"__proto__": {"text": 1}, "text": 1, "text": 2}',
  HASH,
  `evidence://${HASH} evidence://${HASH}`,
  "[".repeat(20_000),
  "😀".repeat(20_000),
  "e\u0301".repeat(10_000),
  `password=${"q1".repeat(9_000)}`,
];
const IDS = ["😀".repeat(200), "../../x", "'; DROP TABLE runs; --", HASH].map((id) =>
  id.replaceAll(" ", "_"),
);
/** The first second there is, one before it, and one in the year 10000. */
const TIMES = [0, -1, 253_402_300_800];

describe("the words of a person", () => {
  let home: TestHome;
  let socket: FakeSocket;
  let running: WhatsAppChannel | undefined;
  const failures: unknown[] = [];

  beforeEach(async () => {
    failures.length = 0;
    home = await openHome();
    await setWhatsApp(home.owner, true);
    socket = new FakeSocket();
    const transport = new SocketTransport({ socket, account: ACCOUNT, traits: TRAITS });
    transport.onFailure((error) => failures.push(error));
    running = await startWhatsapp({
      ...{ kernel: home.system, appHome: home.home, env: { APP_GATEWAY_MODE: "mock" } },
      ...{ clock: new SimClock("2026-12-25T07:00:00Z"), url: "http://127.0.0.1:9", transport },
      ...{ account: ACCOUNT, ownerChat: OWNER, answer: async () => "unused", pauseMs: 20 },
      rules: {
        ...{ allowed_senders: [OWNER], groups_enabled: false, allowed_groups: [] },
        ...{ mention: "@assistant", max_replies_per_minute: 200 },
      },
      note: () => undefined,
    });
  });
  afterEach(async () => {
    await running?.close();
    await home.close();
  });

  it("whatever is in a message, it is written down, and the one behind it is read", async () => {
    let sequence = 0;
    for (const remoteJid of [STRANGER, OWNER]) {
      const push = (text: string, name = "", messageTimestamp = 1_798_200_000) => {
        sequence += 1;
        const id = name === "" ? `WA-${sequence}` : name;
        const key = { remoteJid, id, fromMe: false };
        socket.receive({ key, messageTimestamp, message: { conversation: text } });
      };
      for (const text of TEXTS) push(text);
      for (const id of IDS) push("hello", id);
      for (const at of TIMES) push("hello", undefined, at);
    }
    const before = TEXTS.length + IDS.length + TIMES.length;
    // One answer for each message of the owner, and none for the stranger.
    await expect
      .poll(() => new Set(socket.sent.map(({ messageId }) => messageId)).size, { timeout: 60_000 })
      .toBeGreaterThanOrEqual(before);
    expect(new Set(socket.sent.map(({ jid }) => jid))).toEqual(new Set([OWNER]));
    expect(failures).toEqual([]);
  });
});
