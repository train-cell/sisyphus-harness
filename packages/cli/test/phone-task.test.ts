/**
 * A task from the phone (plan §13, function 1, R1). A text of the owner starts a real run of the CLI in a real git project, in an isolated
 * copy with a branch of its own. The answer says what came of it: the summary, the checks, a readable part of the diff, the branch and a
 * local reference for the review. Each case runs against the real kernel, the real channel and the real run, with a played model (the replay
 * of the runtime's test support). Nothing of ours is mocked. stands in: the fake channel is the messenger's server, which a test cannot reach.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { SimClock } from "@harness/cron";
import {
  answerWithTask,
  REPLY_PREFIX,
  startWhatsapp,
  type WhatsAppChannel,
} from "@harness/gateways";
import { BRAND } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { say } from "../../gateways/src/whatsapp/words.ts";
import { type FakeChannel, startFakeChannel } from "../../gateways/test/support/fake-channel.ts";
import { setWhatsApp } from "../../gateways/test/whatsapp/support.ts";
import { says, text } from "../../runtime/test/support/replay.ts";
import { phoneTasks } from "../src/gateway/phone-task.ts";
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

let shop: Workshop;
let channel: FakeChannel;
let running: WhatsAppChannel | undefined;
let seq = 0;

beforeEach(async () => {
  shop = await Workshop.open();
  channel = await startFakeChannel();
  await setWhatsApp(shop.at.owner, true);
  seq = 0;
});
afterEach(async () => {
  await running?.close();
  running = undefined;
  await channel.close();
  await shop.close();
});

/** The channel for the projects that the phone may name. Each one is the project of the scene. */
async function start(projects: readonly string[], words: readonly string[] = []): Promise<void> {
  running = await startWhatsapp({
    kernel: shop.at.system,
    appHome: shop.at.home,
    env: { APP_GATEWAY_MODE: "mock" },
    clock: new SimClock("2026-12-25T07:00:00Z"),
    url: channel.url,
    account: ASSISTANT,
    ownerChat: OWNER_ID,
    rules: RULES,
    answer: answerWithTask(
      phoneTasks({
        io: { env: shop.env, interrupted: new AbortController().signal },
        system: shop.at.system,
        projects: projects.map((project_id) => ({ project_id, root: shop.root })),
        words,
        localOnly: false,
      }),
    ),
    projects: async () => projects.map((project_id) => ({ project_id, name: project_id })),
    note: () => undefined,
    pauseMs: 20,
  });
}

function from(words: string): Record<string, unknown> {
  seq += 1;
  return {
    channel: "whatsapp",
    account: ASSISTANT,
    message_id: `WA-${seq}`,
    sender_id: OWNER_ID,
    chat_id: OWNER_ID,
    chat_kind: "private",
    kind: "text",
    text: words,
    received_at: "2026-12-25T07:00:00Z",
  };
}

/** Everything the channel has sent to the phone, in one text. */
const reply = (): string =>
  channel
    .arrived()
    .map((delivery) => delivery.text)
    .join("\n");

describe("a task from the phone", () => {
  it("a text starts a run in an isolated branch, and the answer tells the summary, the checks, the diff and the reference", async () => {
    await shop.scene([writes("b.txt", "δύο\n"), says(text("Έγραψα το b.txt."))]);
    await start(["harness"], ["--check", "test -f b.txt"]);
    channel.push(from("Γράψε το b.txt"));
    await expect.poll(() => reply()).toContain("Έγραψα το b.txt.");
    const branch = shop
      .git("branch", "--list", `${BRAND.command}/*`)
      .trim()
      .replace(/^[*+]\s*/u, "");
    expect(branch).toMatch(new RegExp(`^${BRAND.command}/\\S+$`, "u"));
    expect(reply()).toContain(say("task_checks", "el", { passed: "1", failed: "0", missing: "0" }));
    expect(reply()).toContain(
      say("task_branch", "el", { branch, files: "1", added: "1", removed: "0" }),
    );
    expect(reply()).toContain("+δύο");
    // The project itself is not changed: the work is in the copy, on its branch.
    expect(existsSync(shop.inProject("b.txt"))).toBe(false);
    const copy = join(`${shop.root}-${BRAND.command}`, branch.slice(`${BRAND.command}/`.length));
    expect(existsSync(join(copy, "b.txt"))).toBe(true);
    // The reference of the answer is a command of this computer, and it shows the run.
    const [, run_id] = reply().match(new RegExp(`${BRAND.command} review (\\S+)`, "u")) ?? [];
    if (run_id === undefined) throw new Error("the answer has no reference to the run");
    expect((await shop.cli(["review", run_id])).exit).toBe(0);
  });

  it("an English request gets the answer in English, and a failing check is counted", async () => {
    await shop.scene([writes("b.txt", "two\n"), says(text("Written b.txt."))]);
    await start(["harness"], ["--check", "test -f missing.txt"]);
    channel.push(from("write b.txt"));
    await expect.poll(() => reply()).toContain("Written b.txt.");
    expect(reply()).toContain(say("task_checks", "en", { passed: "0", failed: "1", missing: "0" }));
    expect(reply()).toMatch(
      new RegExp(`Review it here, on this computer: ${BRAND.command} review \\S+`, "u"),
    );
    expect(reply().startsWith(REPLY_PREFIX)).toBe(true);
  });

  it("with two projects and no word about which one, the phone is asked, and no run starts", async () => {
    await shop.scene([says(text("unused"))]);
    await start(["harness", "other"]);
    channel.push(from("Γράψε το b.txt"));
    await expect.poll(() => channel.arrived().length).toBeGreaterThan(0);
    expect(reply()).not.toContain("Κλάδος");
    const found = (await shop.cli(["history", "--json"])).json() as { runs: unknown[] };
    expect(found.runs).toEqual([]);
  });
});
