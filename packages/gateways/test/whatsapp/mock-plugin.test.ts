/**
 * The whole plugin in mock mode, from a temporary home (plan §19.5, R48, R60): a run of messages in Greek and English, and three checks. No
 * connection leaves the machine: the egress guard records any attempt that is not to the loopback channel of the test. No secret is kept:
 * the kernel of a test is a debug build, whose secrets stay in memory (crates/harness-kernel/src/secret_place.rs), and nothing is stored in
 * the secret store. Nothing is written outside the temporary home: the files of the temporary root that were there before the plugin started
 * are the same as after it, and everything the plugin wrote is under the home of the program.
 * stands in: the messenger, a loopback channel on this machine, which is the only address the test opens; the egress guard lets it through.
 */
import { readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { SimClock } from "@harness/cron";
import { installEgressGuard } from "@harness/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import { startWhatsapp, type WhatsAppChannel } from "../../src/whatsapp/channel.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { playedTransport } from "../support/played-transport.ts";
import { setWhatsApp } from "./support.ts";

const ASSISTANT = "15555550199";
const OWNER_ID = "15555550100@s.whatsapp.net";
const RULES = {
  allowed_senders: ["+1 555 555 0100"],
  groups_enabled: false,
  allowed_groups: [] as string[],
  mention: "@assistant",
  max_replies_per_minute: 500,
};

/** Every file and folder below a folder, as paths relative to it. */
function entriesOf(root: string, folder = root): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = relative(root, join(folder, entry.name));
    return entry.isDirectory() ? [path, ...entriesOf(root, join(folder, entry.name))] : [path];
  });
}

let home: TestHome | undefined;
let channel: FakeChannel | undefined;
let running: WhatsAppChannel | undefined;
let guard: ReturnType<typeof installEgressGuard> | undefined;

afterEach(async () => {
  await running?.close();
  running = undefined;
  guard?.uninstall();
  guard = undefined;
  await channel?.close();
  channel = undefined;
  await home?.close();
  home = undefined;
});

describe("the plugin in mock mode", () => {
  it("a run of messages in Greek and English: nothing leaves, no secret is kept, nothing is written outside the home", async () => {
    guard = installEgressGuard({ allowLoopbackPorts: [] });
    home = await openHome();
    const root = dirname(home.home);
    const before = new Set(entriesOf(root));
    channel = await startFakeChannel();
    guard.allowLoopbackPort(Number(new URL(channel.url).port));
    await setWhatsApp(home.owner, true);
    running = await startWhatsapp({
      kernel: home.system,
      appHome: home.home,
      env: { APP_GATEWAY_MODE: "mock" },
      clock: new SimClock("2026-12-25T07:00:00Z"),
      url: channel.url,
      transport: playedTransport(channel.url),
      account: ASSISTANT,
      ownerChat: OWNER_ID,
      rules: RULES,
      answer: async () => "unused",
      note: () => undefined,
      pauseMs: 20,
    });
    const messages = ["/status", "/models", "γεια σου", "hello there", "/voice text", "/status"];
    for (const [at, text] of messages.entries())
      channel.push({
        channel: "whatsapp",
        account: ASSISTANT,
        message_id: `WA-mock-${at}`,
        sender_id: OWNER_ID,
        chat_id: OWNER_ID,
        chat_kind: "private",
        kind: "text",
        text,
        received_at: "2026-12-25T07:00:00Z",
      });
    await expect
      .poll(
        () => channel?.arrived().filter((item) => item.text.startsWith(REPLY_PREFIX)).length ?? 0,
        { interval: 20, timeout: 30_000 },
      )
      .toBeGreaterThanOrEqual(messages.length);

    // 1. Nothing leaves the machine.
    expect(guard.attempts).toEqual([]);
    expect(() => guard?.assertZeroExternalEgress()).not.toThrow();

    // 2. No secret is kept: the plugin has none to keep in mock mode, and the kernel has none under this name.
    const secret = await home.system.call("trust.secret_status", { name: "whatsapp.account" });
    expect(secret).toMatchObject({ is_set: false });

    // 3. Nothing is written outside the home of the program: the temporary root has the same entries as before, apart from the home.
    const inHome = relative(root, home.home);
    const outside = entriesOf(root).filter(
      (entry) => !before.has(entry) && entry !== inHome && !entry.startsWith(`${inHome}/`),
    );
    expect(outside).toEqual([]);
  });
});
