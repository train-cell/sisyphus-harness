/**
 * A task from the phone that is begun again (plan §13, function 1, R1). The gateway is a process of its own, and it is killed with SIGKILL
 * while the run works; a gateway that starts again finds the run of the message by its key and follows it. Nothing is mocked: the kernel and
 * the run are real, the channel is the fake one that speaks the mock protocol, and the model is the played one.
 * stands in: the messenger's server, which a test cannot reach; the fake channel is on loopback.
 */
import { spawn } from "node:child_process";
import { existsSync, openSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type FakeChannel, startFakeChannel } from "../../gateways/test/support/fake-channel.ts";
import { setWhatsApp } from "../../gateways/test/whatsapp/support.ts";
import { says, text } from "../../runtime/test/support/replay.ts";
import { Workshop, writes } from "./support/workshop.ts";

const ASSISTANT = "15555550199";
const OWNER_ID = "15555550100@s.whatsapp.net";
const RULES = {
  allowed_senders: ["+1 555 555 0100"],
  groups_enabled: false,
  allowed_groups: [] as string[],
  mention: "@assistant",
  max_replies_per_minute: 500,
};
const CHILD = fileURLToPath(new URL("./support/phone-gateway.ts", import.meta.url));

let shop: Workshop;
let channel: FakeChannel;
let children: Array<ReturnType<typeof spawn>> = [];

beforeEach(async () => {
  shop = await Workshop.open();
  channel = await startFakeChannel();
  await setWhatsApp(shop.at.owner, true);
  children = [];
});
afterEach(async () => {
  for (const child of children) child.kill("SIGKILL");
  await channel.close();
  await shop.close();
});

/** One gateway process, given the scene's project and the fake channel. It writes its `ready` file when it takes messages. */
function gateway(ready: string) {
  const child = spawn(process.execPath, [CHILD], {
    env: {
      ...shop.env,
      PHONE_GATEWAY_CONFIG: JSON.stringify({
        url: channel.url,
        account: ASSISTANT,
        ownerChat: OWNER_ID,
        rules: RULES,
        root: shop.root,
        words: ["--check", "test -f b.txt"],
        ready,
      }),
    },
    // The child writes its own log, so that a failure of the gateway can be read by the test.
    stdio: [
      "ignore",
      openSync(join(shop.at.home, `gateway-${children.length}.log`), "w"),
      "inherit",
    ],
  });
  children.push(child);
  return child;
}

function from(words: string): Record<string, unknown> {
  return {
    channel: "whatsapp",
    account: ASSISTANT,
    message_id: "WA-restart-1",
    sender_id: OWNER_ID,
    chat_id: OWNER_ID,
    chat_kind: "private",
    kind: "text",
    text: words,
    received_at: "2026-12-25T07:00:00Z",
  };
}

const runsOf = async () => (await shop.at.system.call("run.list", { limit: 10 })).runs;

describe("a task from the phone that is begun again", () => {
  it("a gateway killed while its run works starts again: one run in the kernel, one answer in the chat", async () => {
    await shop.scene([writes("b.txt", "δύο\n"), says(text("Έγραψα το b.txt.", 4_000))]);
    const ready = join(shop.at.home, "ready-1");
    const first = gateway(ready);
    await expect.poll(() => existsSync(ready), { timeout: 60_000 }).toBe(true);
    channel.push(from("Γράψε το b.txt"));
    // The run has begun in the kernel: now the gateway is killed, with the run at work.
    await expect.poll(async () => (await runsOf()).length, { timeout: 60_000 }).toBe(1);
    // The kill comes while the run works. A run that is only accepted or queued is another case: its recovery after a crash is wake recovery (M6.5).
    await expect.poll(async () => (await runsOf())[0]?.state, { timeout: 60_000 }).toBe("running");
    first.kill("SIGKILL");
    await new Promise((done) => first.once("exit", done));
    rmSync(ready);
    const second = gateway(ready);
    await expect.poll(() => existsSync(ready), { timeout: 60_000 }).toBe(true);
    // The messenger delivers again a message that no answer has been given for: the same message ID, so the same key.
    channel.push(from("Γράψε το b.txt"));
    await expect
      .poll(
        () =>
          channel
            .arrived()
            .map((item) => item.text)
            .join("\n"),
        { timeout: 60_000 },
      )
      .toContain("Έγραψα το b.txt.");
    expect(await runsOf()).toHaveLength(1);
    const answers = channel.arrived().filter((item) => item.text.includes("Έγραψα"));
    expect(answers).toHaveLength(1);
    second.kill("SIGKILL");
  });
});
