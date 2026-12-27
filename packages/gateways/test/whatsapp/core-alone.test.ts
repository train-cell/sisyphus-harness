/**
 * The core runs without the WhatsApp plugin (plan §13, M6.4 brief): no file of the core names the plugin, and a message on a channel of its own
 * is answered by the core with the real kernel, with no folder of the plugin made. The core is M6.2's; this test does not change it.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { startChannel } from "../../src/core/channel.ts";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import { pluginFolder } from "../../src/whatsapp/paths.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { gatewayOn, inbound, transportTo, workerOn } from "../support/fixtures.ts";
import { openHome, type TestHome } from "../support/kernel.ts";

let home: TestHome;
let channel: FakeChannel;

beforeEach(async () => {
  home = await openHome();
  channel = await startFakeChannel();
});
afterEach(async () => {
  await channel.close();
  await home.close();
});

it("no file of the core names the WhatsApp plugin", () => {
  const core = fileURLToPath(new URL("../../src/core/", import.meta.url));
  for (const file of readdirSync(core).filter((name) => name.endsWith(".ts"))) {
    const text = readFileSync(join(core, file), "utf8");
    expect(text, file).not.toMatch(/whatsapp/i);
  }
});

it("a message on a channel of its own is answered by the core, and no folder of the plugin is made", async () => {
  const gateway = gatewayOn(home.system, { answer: async ({ text }) => `core: ${text}` });
  const running = await startChannel({
    transport: transportTo(channel),
    gateway,
    worker: workerOn(home.system, channel),
    note: () => undefined,
    pauseMs: 20,
  });
  try {
    channel.push(inbound({ message_id: "core-1", text: "#harness say hello" }));
    await expect
      .poll(() => channel.arrived().some((item) => item.text.startsWith(REPLY_PREFIX)), {
        interval: 20,
        timeout: 30_000,
      })
      .toBe(true);
    expect(channel.arrived().find((item) => item.text.startsWith(REPLY_PREFIX))?.text).toContain(
      "core: ",
    );
    expect(existsSync(pluginFolder(home.home))).toBe(false);
  } finally {
    await running.close();
  }
});
