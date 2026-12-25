/**
 * Voice notes on WhatsApp (plan §13, function 2, H15; R2, R37). A voice note is heard by the local speech program, and its words are
 * answered as a request, never as a command. The audio is kept in the temporary folder of the plugin only during its turn: it is gone when
 * the turn ends, also when the program fails, and a process that was killed leaves it for the next start to remove.
 * The channel, the kernel and the voice package (`@harness/voice`) are real. Only the speech program is a stand-in
 * (test/support/speech-stand-in.mjs): the real one needs a model that the owner installs.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SimClock } from "@harness/cron";
import type { ContractTypes } from "@harness/protocol";
import { type VoiceFlag, VoiceFlags, VoiceProgram } from "@harness/voice";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import { startWhatsapp, type WhatsAppChannel } from "../../src/whatsapp/channel.ts";
import { pluginFolder } from "../../src/whatsapp/paths.ts";
import { say } from "../../src/whatsapp/words.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { setWhatsApp } from "./support.ts";

const ASSISTANT = "15555550199";
const OWNER_ID = "15555550100@s.whatsapp.net";
const STRANGER_ID = "15555550102@s.whatsapp.net";
const RULES = {
  allowed_senders: ["+1 555 555 0100", "+1 555 555 0101"],
  groups_enabled: false,
  allowed_groups: [] as string[],
  mention: "@assistant",
  max_replies_per_minute: 500,
};
const STAND_IN = fileURLToPath(new URL("../support/speech-stand-in.mjs", import.meta.url));
const CHILD = fileURLToPath(new URL("../support/sound-turn.ts", import.meta.url));
const AUDIO = new Uint8Array([79, 103, 103, 83]);
const MOST_BYTES = 25 * 1024 * 1024;

let home: TestHome;
let channel: FakeChannel;
let running: WhatsAppChannel | undefined;
let seq = 0;
let fetched = 0;
let mark = "";

beforeEach(async () => {
  home = await openHome();
  channel = await startFakeChannel();
  await setWhatsApp(home.owner, true);
  seq = 0;
  fetched = 0;
  mark = join(home.home, "stand-in.log");
  mkdirSync(home.home, { recursive: true });
});
afterEach(async () => {
  await running?.close();
  running = undefined;
  await channel.close();
  await home.close();
});

type FeatureFlag = ContractTypes["FeatureFlag"];

const row = (flag: VoiceFlag): FeatureFlag => ({
  flag_id: flag === "hear" ? "voice.hear" : "voice.speak",
  model_id: "*",
  value: { kind: "switch", value: true },
  default_value: { kind: "switch", value: false },
  proven_benefit: false,
  times_fired_30d: 0,
  updated_at: "2026-12-25T07:00:00Z",
});

/** The channel with voice on or off, and a stand-in speech program that does what `env` says. */
async function start(
  env: Record<string, string>,
  on: readonly VoiceFlag[] = ["hear"],
): Promise<void> {
  running = await startWhatsapp({
    kernel: home.system,
    appHome: home.home,
    env: { APP_GATEWAY_MODE: "mock" },
    clock: new SimClock("2026-12-25T07:00:00Z"),
    url: channel.url,
    account: ASSISTANT,
    ownerChat: OWNER_ID,
    rules: RULES,
    answer: async (request) => `answer to ${request.text ?? ""}`,
    projects: async () => [{ project_id: "harness", name: "harness" }],
    note: () => undefined,
    pauseMs: 20,
    voice: {
      program: new VoiceProgram({
        command: [process.execPath, STAND_IN],
        env: { STAND_IN_MARK: mark, ...env },
      }),
      flags: new VoiceFlags(on.map(row)),
      fetchSound: async () => {
        fetched += 1;
        return AUDIO;
      },
    },
  });
}

function from(text: string, sender = OWNER_ID): Record<string, unknown> {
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

function voiceFrom(sender = OWNER_ID): Record<string, unknown> {
  seq += 1;
  return {
    channel: "whatsapp",
    account: ASSISTANT,
    message_id: `WA-V${seq}`,
    sender_id: sender,
    chat_id: sender,
    chat_kind: "private",
    kind: "voice",
    media_ref: `media-${seq}`,
    received_at: "2026-12-25T07:00:00Z",
  };
}

const texts = (): string[] => channel.arrived().map((delivery) => delivery.text);
const tmpFiles = (): string[] => readdirSync(join(pluginFolder(home.home), "tmp"));
// The stand-in writes its lines here; without a file the program never started, so nothing was heard.
const logged = (): string => (existsSync(mark) ? readFileSync(mark, "utf8") : "");
const heardLines = (): string[] => logged().match(/^(hear|say) \S+$/gmu) ?? [];
const startedPid = (): number => {
  const line = logged()
    .split("\n")
    .find((entry) => entry.startsWith("started "));
  if (line === undefined) throw new Error("the stand-in did not start");
  return Number(line.slice("started ".length));
};

describe("voice", () => {
  it("voice notes are off until the owner turns them on: one sentence in each language, and nothing is heard", async () => {
    await start({ STAND_IN_TEXT: "never heard" }, []);
    channel.push(voiceFrom());
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}${say("voice_off", "both")}`);
    expect(fetched).toBe(0);
    expect(heardLines()).toEqual([]);
  });

  it("a voice note is heard: the echo of what was heard comes first, then the words are answered as a request", async () => {
    await start({ STAND_IN_TEXT: "what is the status of the build", STAND_IN_LANGUAGE: "en" });
    channel.push(voiceFrom());
    await expect
      .poll(() => texts())
      .toContain(`${REPLY_PREFIX}I heard: “what is the status of the build”`);
    await expect
      .poll(() => texts())
      .toContain(`${REPLY_PREFIX}answer to what is the status of the build`);
    expect(fetched).toBe(1);
  });

  it("a Greek voice note is heard and echoed in Greek", async () => {
    await start({ STAND_IN_TEXT: "πού είναι το αρχείο", STAND_IN_LANGUAGE: "el" });
    channel.push(voiceFrom());
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}Άκουσα: «πού είναι το αρχείο»`);
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}answer to πού είναι το αρχείο`);
  });

  it("a heard voice is never a command: a spoken 'approve' is a request, and the command path does not see it", async () => {
    await start({ STAND_IN_TEXT: "approve SIS-1 ABCD-EFGH", STAND_IN_LANGUAGE: "en" });
    channel.push(voiceFrom());
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}answer to approve SIS-1 ABCD-EFGH`);
    expect(texts().some((text) => text.includes(say("approval_allowed", "en")))).toBe(false);
  });

  it("the audio is in the temporary folder during its turn, and gone when the program fails in that turn", async () => {
    await start({ STAND_IN_MODE: "hang" });
    channel.push(voiceFrom());
    await expect.poll(() => heardLines()).toContain("hear 1");
    expect(tmpFiles()).toHaveLength(1);
    expect(readFileSync(join(pluginFolder(home.home), "tmp", tmpFiles()[0] ?? ""))).toEqual(
      Buffer.from(AUDIO),
    );
    process.kill(startedPid(), "SIGKILL");
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}${say("voice_failed", "both")}`);
    expect(tmpFiles()).toEqual([]);
  });

  it("the audio is gone after its turn, also when the program answers with an error", async () => {
    await start({ STAND_IN_MODE: "fail" });
    channel.push(voiceFrom());
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}${say("voice_failed", "both")}`);
    expect(tmpFiles()).toEqual([]);
  });

  it("a process killed in the middle of a turn leaves its audio, and the next start removes it", async () => {
    const child = spawn(process.execPath, [CHILD], {
      env: { ...process.env, APP_HOME: home.home },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await new Promise<void>((resolve, reject) => {
      child.stdout.on("data", (chunk: Buffer) => {
        if (chunk.toString("utf8").includes("in turn")) resolve();
      });
      child.once("exit", (code) => reject(new Error(`the child ended early with ${code}`)));
    });
    expect(tmpFiles()).toHaveLength(1);
    child.kill("SIGKILL");
    await new Promise((resolve) => child.once("exit", resolve));
    expect(tmpFiles()).toHaveLength(1);
    await start({ STAND_IN_TEXT: "unused" }, []);
    expect(tmpFiles()).toEqual([]);
  });

  it("a voice note longer than the program takes is refused before the program starts", async () => {
    running = await startWhatsapp({
      kernel: home.system,
      appHome: home.home,
      env: { APP_GATEWAY_MODE: "mock" },
      clock: new SimClock("2026-12-25T07:00:00Z"),
      url: channel.url,
      account: ASSISTANT,
      ownerChat: OWNER_ID,
      rules: RULES,
      answer: async () => "unused",
      note: () => undefined,
      pauseMs: 20,
      voice: {
        program: new VoiceProgram({
          command: [process.execPath, STAND_IN],
          env: { STAND_IN_MARK: mark },
        }),
        flags: new VoiceFlags([row("hear")]),
        fetchSound: async () => new Uint8Array(MOST_BYTES + 1),
      },
    });
    channel.push(voiceFrom());
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}${say("voice_long", "both")}`);
    expect(heardLines()).toEqual([]);
  });

  it("a voice note from a sender who is not allowed is neither fetched nor heard", async () => {
    await start({ STAND_IN_TEXT: "unused" });
    channel.push(voiceFrom(STRANGER_ID));
    channel.push(from("/voice text"));
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}Answers: always text.`);
    expect(fetched).toBe(0);
    expect(heardLines()).toEqual([]);
  });

  it("/voice sets the answers of this chat, and says that the sound is not sent in this version", async () => {
    await start({ STAND_IN_TEXT: "unused" });
    channel.push(from("/voice audio"));
    await expect
      .poll(() => texts())
      .toContain(
        `${REPLY_PREFIX}Answers: always with sound.\n${say("voice_sound_not_sent", "en")}`,
      );
    channel.push(from("/voice text"));
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}Answers: always text.`);
  });
});
