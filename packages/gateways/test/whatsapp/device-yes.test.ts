/**
 * The owner's yes from WhatsApp (plan Appendix B, M6.4 brief, step 1). The owner's account is a paired device of the kernel that acts for the
 * owner. The kernel decides a yes only from such a device, so the layer answers over the connection of that device, and only for that. Each
 * case here runs against a real kernel: the device is paired through the kernel's own invitation, and the yes is the kernel's decision.
 */
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SimClock } from "@harness/cron";
import { BRAND } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startWhatsapp, type WhatsAppChannel } from "../../src/whatsapp/channel.ts";
import { allowApprovals, denyApprovals, deviceFileOf } from "../../src/whatsapp/device.ts";
import { say } from "../../src/whatsapp/words.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { playedTransport } from "../support/played-transport.ts";
import { commitAll, type MadeCard, makeCard, proposeJob } from "./cards.ts";
import { setWhatsApp } from "./support.ts";

const ASSISTANT = "15555550199";
const OWNER_ID = "15555550100@s.whatsapp.net";
const SECOND_ID = "15555550101@s.whatsapp.net";
const RULES = {
  allowed_senders: ["+1 555 555 0100", "+1 555 555 0101"],
  groups_enabled: false,
  allowed_groups: [] as string[],
  mention: "@assistant",
  max_replies_per_minute: 500,
};

let home: TestHome;
let channel: FakeChannel;
let running: WhatsAppChannel | undefined;
let seq = 0;

beforeEach(async () => {
  home = await openHome();
  channel = await startFakeChannel();
  seq = 0;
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
});
afterEach(async () => {
  await running?.close();
  running = undefined;
  await channel.close();
  await home.close();
});

function from(sender: string, text: string): Record<string, unknown> {
  seq += 1;
  return {
    channel: "whatsapp",
    account: ASSISTANT,
    message_id: `WA-${seq}`,
    sender_id: sender,
    chat_id: sender,
    chat_kind: "private",
    kind: "text",
    text,
    received_at: "2026-12-25T07:00:00Z",
  };
}

const sentTexts = (): string[] => channel.arrived().map((item) => item.text);
const LOOK = "/models";

async function waitForText(needle: string): Promise<void> {
  await expect
    .poll(() => sentTexts().some((text) => text.includes(needle)), {
      interval: 20,
      timeout: 30_000,
    })
    .toBe(true);
}

async function waitingIds(): Promise<string[]> {
  const { questions } = await home.system.call("trust.approval_list", {});
  return questions.map((question) => question.approval.approval_id);
}

/** The card of a question is out, and the answer of the owner is given. */
async function cardOut(card: Pick<MadeCard, "short_code">): Promise<void> {
  channel.push(from(OWNER_ID, LOOK));
  await waitForText(card.short_code);
}

describe("a job that a run proposes", () => {
  it("that works goes to the computer for its yes, and a reminder is answered here", async () => {
    await allowApprovals(home.owner, home.system, home.home);
    const jobs = async () => (await home.system.call("cron.list", { limit: 10 })).items;
    const work = await proposeJob(home, "task");
    await cardOut(work);
    const card = sentTexts().find((text) => text.includes(work.short_code)) ?? "";
    expect(card).toContain(`${BRAND.command} approve ${work.short_code}`);
    expect(card).not.toContain("approve SIS-1");
    // Whoever writes it anyway hears a no of the kernel, and the question waits on.
    channel.push(from(OWNER_ID, `approve SIS-1 ${work.short_code}`));
    await waitForText(say("approval_kernel_refused", "en"));
    expect(await waitingIds()).toContain(work.approval_id);
    expect(await jobs()).toEqual([]);

    const reminder = await proposeJob(home, "remind");
    await cardOut(reminder);
    channel.push(from(OWNER_ID, `approve SIS-2 ${reminder.short_code}`));
    await waitForText(say("approval_allowed", "en"));
    expect(await waitingIds()).toEqual([work.approval_id]);
    expect(await jobs()).toHaveLength(1);
  });
});

describe("what leaves this computer", () => {
  it("goes to the computer for its yes: its card has the command and no code to send from here", async () => {
    await allowApprovals(home.owner, home.system, home.home);
    const push = await makeCard(home, "git push origin main");
    await cardOut(push);
    const cardOf = (code: string) => sentTexts().find((text) => text.includes(code)) ?? "";
    expect(cardOf(push.short_code)).toContain(`${BRAND.command} approve ${push.short_code}`);
    expect(cardOf(push.short_code)).not.toContain("approve SIS-1");
    // A question that this device may answer has its code, as before.
    const local = await makeCard(home);
    await cardOut(local);
    expect(cardOf(local.short_code)).toContain(`approve SIS-2 ${local.short_code}`);
    expect(await waitingIds()).toHaveLength(2);
  });
});

describe("the owner's yes through the paired device", () => {
  it("a yes from the owner's chat, given by the paired device, is decided by the kernel, and the command that waited runs", async () => {
    await allowApprovals(home.owner, home.system, home.home);
    const card = await makeCard(home);
    await cardOut(card);
    channel.push(from(OWNER_ID, `approve SIS-1 ${card.short_code}`));
    await waitForText(say("approval_allowed", "en"));
    expect(await waitingIds()).not.toContain(card.approval_id);
    // The waiting step of the run is the command with the approval: the kernel lets it run only after the yes.
    await home.system.call("trust.run_sandboxed", {
      command_id: `cmd-${card.approval_id}`,
      run_id: card.run_id,
      lease_epoch: card.lease_epoch,
      request: {
        permission: "process_exec",
        tool_class: "shell",
        command: { shell: card.command },
      },
      approval_id: card.approval_id,
    });
    expect(existsSync(join(card.root, "b"))).toBe(true);
  });

  it("a file that changed between the card and the yes is refused by the run, and the command does not run", async () => {
    await allowApprovals(home.owner, home.system, home.home);
    const card = await makeCard(home);
    await cardOut(card);
    // The file is what the card asked about; it changes before the owner answers.
    writeFileSync(join(card.root, "a"), "άλλο κείμενο");
    channel.push(from(OWNER_ID, `approve SIS-1 ${card.short_code}`));
    await waitForText(say("approval_allowed", "en"));
    // The kernel recorded the yes. The run builds the command again before it runs, and the file is not what was approved.
    await expect(
      home.system.call("trust.run_sandboxed", {
        command_id: `cmd-${card.approval_id}`,
        run_id: card.run_id,
        lease_epoch: card.lease_epoch,
        request: {
          permission: "process_exec",
          tool_class: "shell",
          command: { shell: card.command },
        },
        approval_id: card.approval_id,
      }),
    ).rejects.toMatchObject({ code: "ERR_APPROVAL_DRIFT" });
    expect(existsSync(join(card.root, "b"))).toBe(false);
  });

  it("a commit of the project between the card and the yes is refused by the run: the base has moved", async () => {
    await allowApprovals(home.owner, home.system, home.home);
    const card = await makeCard(home, "cp a b", undefined, { git: true });
    await cardOut(card);
    // Another file of the project changes: the file of the command is the same, but the base revision has moved.
    writeFileSync(join(card.root, "other.txt"), "άλλο");
    commitAll(card.root, "after the card");
    channel.push(from(OWNER_ID, `approve SIS-1 ${card.short_code}`));
    await waitForText(say("approval_allowed", "en"));
    await expect(
      home.system.call("trust.run_sandboxed", {
        command_id: `cmd-${card.approval_id}`,
        run_id: card.run_id,
        lease_epoch: card.lease_epoch,
        request: {
          permission: "process_exec",
          tool_class: "shell",
          command: { shell: card.command },
        },
        approval_id: card.approval_id,
      }),
    ).rejects.toMatchObject({ code: "ERR_STALE_BASE" });
    expect(existsSync(join(card.root, "b"))).toBe(false);
  });

  it("without a paired device the yes is not sent to the kernel, and the owner is told to answer at the computer", async () => {
    const card = await makeCard(home);
    await cardOut(card);
    channel.push(from(OWNER_ID, `approve SIS-1 ${card.short_code}`));
    const command = `${BRAND.command} approve ${card.short_code}`;
    await waitForText(say("answer_at_computer", "en", { command }));
    expect(sentTexts().some((text) => text.includes("ERR_DENIED"))).toBe(false);
    expect(await waitingIds()).toContain(card.approval_id);
  });

  it("a device that the owner took back gives the same answer as none", async () => {
    await allowApprovals(home.owner, home.system, home.home);
    await denyApprovals(home.owner, home.home);
    const card = await makeCard(home);
    await cardOut(card);
    channel.push(from(OWNER_ID, `approve SIS-1 ${card.short_code}`));
    await waitForText(
      say("answer_at_computer", "en", { command: `${BRAND.command} approve ${card.short_code}` }),
    );
    expect(await waitingIds()).toContain(card.approval_id);
  });

  it("a token file that other people can read is not used: the owner is told to answer at the computer", async () => {
    await allowApprovals(home.owner, home.system, home.home);
    chmodSync(deviceFileOf(home.home), 0o644);
    const card = await makeCard(home);
    await cardOut(card);
    channel.push(from(OWNER_ID, `approve SIS-1 ${card.short_code}`));
    await waitForText(
      say("answer_at_computer", "en", { command: `${BRAND.command} approve ${card.short_code}` }),
    );
    expect(await waitingIds()).toContain(card.approval_id);
  });

  it.each(["", '{"device_id":"dev', "null", "[]"])(
    "a damaged file of the device (%j) is not used: the owner is told to answer at the computer",
    async (left) => {
      await allowApprovals(home.owner, home.system, home.home);
      writeFileSync(deviceFileOf(home.home), left);
      const card = await makeCard(home);
      await cardOut(card);
      channel.push(from(OWNER_ID, `approve SIS-1 ${card.short_code}`));
      await waitForText(
        say("answer_at_computer", "en", { command: `${BRAND.command} approve ${card.short_code}` }),
      );
      expect(await waitingIds()).toContain(card.approval_id);
    },
  );

  it.each([
    ["damaged", () => writeFileSync(deviceFileOf(home.home), "")],
    ["gone", () => rmSync(deviceFileOf(home.home))],
    [
      "a folder",
      () => {
        rmSync(deviceFileOf(home.home));
        mkdirSync(join(deviceFileOf(home.home), "in-it"), { recursive: true });
      },
    ],
  ])("the owner takes the device back also when its file is %s", async (_, breakIt) => {
    await allowApprovals(home.owner, home.system, home.home);
    breakIt();
    await denyApprovals(home.owner, home.home);
    expect((await home.system.call("trust.device_list", {})).devices).toEqual([]);
    expect(existsSync(deviceFileOf(home.home))).toBe(false);
  });

  it("with a damaged file nothing acts for the owner, so a second allow names the way out and does not say that it acts", async () => {
    await allowApprovals(home.owner, home.system, home.home);
    writeFileSync(deviceFileOf(home.home), "");
    const again = allowApprovals(home.owner, home.system, home.home);
    await expect(again).rejects.toThrow(`${BRAND.command} gateway whatsapp deny-approvals`);
    await denyApprovals(home.owner, home.home);
    await allowApprovals(home.owner, home.system, home.home);
    expect((await home.system.call("trust.device_list", {})).devices).toHaveLength(1);
  });

  it("an answer that is given twice is taken once: the second is refused as closed", async () => {
    await allowApprovals(home.owner, home.system, home.home);
    const card = await makeCard(home);
    await cardOut(card);
    channel.push(from(OWNER_ID, `approve SIS-1 ${card.short_code}`));
    await waitForText(say("approval_allowed", "en"));
    channel.push(from(OWNER_ID, `approve SIS-1 ${card.short_code}`));
    await waitForText(say("refused_closed", "en"));
    expect(sentTexts().filter((text) => text.includes(say("approval_allowed", "en")))).toHaveLength(
      1,
    );
  });

  it("two answers at once: the kernel takes one, and the other is refused as closed", async () => {
    await allowApprovals(home.owner, home.system, home.home);
    const card = await makeCard(home);
    await cardOut(card);
    channel.push(from(OWNER_ID, `approve SIS-1 ${card.short_code}`));
    channel.push(from(OWNER_ID, `approve SIS-1 ${card.short_code}`));
    await waitForText(say("refused_closed", "en"));
    expect(sentTexts().filter((text) => text.includes(say("approval_allowed", "en")))).toHaveLength(
      1,
    );
    expect(await waitingIds()).not.toContain(card.approval_id);
  });

  it("a forwarded yes is another person's words: nothing is approved, and the question stays open", async () => {
    await allowApprovals(home.owner, home.system, home.home);
    const card = await makeCard(home);
    await cardOut(card);
    channel.push({ ...from(OWNER_ID, `approve SIS-1 ${card.short_code}`), forwarded: true });
    // The core answers a text without a project with the names of the projects; that answer says the forwarded text was handled.
    await waitForText("There is no project here yet");
    expect(await waitingIds()).toContain(card.approval_id);
    expect(sentTexts().some((text) => text.includes(say("approval_allowed", "en")))).toBe(false);
  });

  it("a second allowed sender is told that the answer is for the owner, and the kernel is not asked", async () => {
    await allowApprovals(home.owner, home.system, home.home);
    const card = await makeCard(home);
    await cardOut(card);
    channel.push(from(SECOND_ID, `approve SIS-1 ${card.short_code}`));
    await waitForText(say("refused_owner_only", "en"));
    expect(sentTexts().some((text) => text.includes("ERR_DENIED"))).toBe(false);
    expect(await waitingIds()).toContain(card.approval_id);
  });
});
