/**
 * Voice notes on WhatsApp (plan §13, function 2, H15; R2, R37). A voice note is heard by the local speech program, and its words are
 * answered as a request, never as a command. The audio is kept in the temporary folder of the plugin only during its turn: it is gone when
 * the turn ends, also when the program fails, and a process that was killed leaves it for the next start to remove.
 * The channel, the kernel and the voice package (`@harness/voice`) are real. Only the speech program is a stand-in
 * (test/support/speech-stand-in.mjs): the real one needs a model that the owner installs.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SimClock } from "@harness/cron";
import type { ContractTypes } from "@harness/protocol";
import { type VoiceFlag, VoiceFlags, VoiceProgram } from "@harness/voice";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import type { AnswerRequest } from "../../src/core/gateway.ts";
import { waitingRows } from "../../src/core/outbox.ts";
import { startWhatsapp, type WhatsAppChannel } from "../../src/whatsapp/channel.ts";
import { pluginFolder } from "../../src/whatsapp/paths.ts";
import type { VoiceWiring } from "../../src/whatsapp/voice.ts";
import { say } from "../../src/whatsapp/words.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { playedTransport } from "../support/played-transport.ts";
import { makeCard } from "./cards.ts";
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
let clock: SimClock;

beforeEach(async () => {
  clock = new SimClock("2026-12-25T07:00:00Z");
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
  answer: (request: AnswerRequest) => Promise<string> = async (request) =>
    `answer to ${request.text}`,
  // stands in: the switches of the owner, which the program reads from the kernel for each note.
  flags: VoiceWiring["flags"] = async () => new VoiceFlags(on.map(row)),
): Promise<void> {
  running = await startWhatsapp({
    kernel: home.system,
    appHome: home.home,
    env: { APP_GATEWAY_MODE: "mock" },
    clock,
    url: channel.url,
    transport: playedTransport(channel.url),
    account: ASSISTANT,
    ownerChat: OWNER_ID,
    rules: RULES,
    answer,
    projects: async () => [{ project_id: "harness", name: "harness" }],
    note: () => undefined,
    pauseMs: 20,
    voice: {
      program: new VoiceProgram({
        command: [process.execPath, STAND_IN],
        env: { STAND_IN_MARK: mark, ...env },
      }),
      flags,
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

  it("a spoken yes while a question waits decides nothing and begins no task: the card comes once more, as after a typed one", async () => {
    const begun: string[] = [];
    await start({ STAND_IN_TEXT: "Ναι.", STAND_IN_LANGUAGE: "el" }, ["hear"], async ({ text }) => {
      begun.push(text);
      return `answer to ${text}`;
    });
    const card = await makeCard(home);
    await expect.poll(() => texts().some((one) => one.includes(card.short_code))).toBe(true);
    channel.push(voiceFrom());
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}Άκουσα: «Ναι.»`);
    await expect.poll(() => texts().at(-1) ?? "").toContain(`${say("card_bare", "el")}\n[SIS-1]`);
    channel.push(from("μια δουλειά"));
    await expect.poll(() => begun).toEqual(["μια δουλειά"]);
  });

  it("a spoken yes while a reminder waits for one keeps nothing and begins no task: the owner hears to type it, and the typed one counts", async () => {
    const begun: string[] = [];
    await start({ STAND_IN_TEXT: "Ναι.", STAND_IN_LANGUAGE: "el" }, ["hear"], async ({ text }) => {
      begun.push(text);
      return `answer to ${text}`;
    });
    channel.push(from("θύμισέ μου αύριο στις 9 να πάρω ψωμί"));
    await expect.poll(() => texts().at(-1) ?? "").toContain("Απάντησε ναι για να μείνει.");
    channel.push(voiceFrom());
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}${say("word_not_typed", "el")}`);
    channel.push(from("ναι"));
    await expect.poll(() => texts().at(-1) ?? "").toContain("Κρατήθηκε. Πρώτη φορά:");
    expect(begun).toEqual([]);
    // Nothing waits any more, so the same word goes on with the talk.
    channel.push(voiceFrom());
    await expect.poll(() => begun).toEqual(["Ναι."]);
  });

  it("a spoken yes goes on with the talk when the reminder has waited for longer than a yes counts", async () => {
    await start({ STAND_IN_TEXT: "Ναι.", STAND_IN_LANGUAGE: "el" });
    channel.push(from("θύμισέ μου αύριο στις 9 να πάρω ψωμί"));
    await expect.poll(() => texts().at(-1) ?? "").toContain("Απάντησε ναι για να μείνει.");
    clock.advance(61 * 60_000);
    channel.push(voiceFrom());
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}answer to Ναι.`);
  });

  it("a spoken task that comes while another one works hears that it waits its turn", async () => {
    let finish = (): void => undefined;
    const held = new Promise<void>((done) => {
      finish = done;
    });
    const begun: string[] = [];
    let wasShown = false;
    await start({ STAND_IN_TEXT: "το δεύτερο", STAND_IN_LANGUAGE: "el" }, ["hear"], async (one) => {
      begun.push(one.text);
      wasShown = texts().includes(`${REPLY_PREFIX}Άκουσα: «το δεύτερο»`);
      if (begun.length === 1) await held;
      return `answer to ${one.text}`;
    });
    channel.push(from("το πρώτο"));
    await expect.poll(() => begun).toEqual(["το πρώτο"]);
    channel.push(voiceFrom());
    await expect
      .poll(() => texts().filter((one) => one.includes(say("task_waits", "el"))))
      .toHaveLength(1);
    finish();
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}answer to το δεύτερο`);
    // What was heard is on the phone before the work with it begins.
    expect(wasShown).toBe(true);
  });

  it("a switch that the owner turns off counts for the next voice note, without a new start", async () => {
    let on: readonly VoiceFlag[] = ["hear"];
    await start(
      { STAND_IN_TEXT: "το πρώτο", STAND_IN_LANGUAGE: "el" },
      on,
      undefined,
      async () => new VoiceFlags(on.map(row)),
    );
    channel.push(voiceFrom());
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}answer to το πρώτο`);
    on = [];
    channel.push(voiceFrom());
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}${say("voice_off", "both")}`);
    expect(fetched).toBe(1);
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

  it("the start removes the audio that a killed turn has left, and nothing else that lies in that folder", async () => {
    const folder = join(pluginFolder(home.home), "tmp");
    const mine = `${"0a".repeat(16)}.audio`;
    mkdirSync(join(folder, "a folder"), { recursive: true });
    writeFileSync(join(folder, "a folder", "kept"), "kept");
    writeFileSync(join(folder, "notes.txt"), "kept");
    writeFileSync(join(folder, mine), "sound");
    await start({ STAND_IN_TEXT: "unused" }, []);
    expect(tmpFiles().sort()).toEqual(["a folder", "notes.txt"]);
    expect(readdirSync(join(folder, "a folder"))).toEqual(["kept"]);
  });

  it("a voice note longer than the program takes is refused before the program starts", async () => {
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
      voice: {
        program: new VoiceProgram({
          command: [process.execPath, STAND_IN],
          env: { STAND_IN_MARK: mark },
        }),
        flags: async () => new VoiceFlags([row("hear")]),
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
        `${REPLY_PREFIX}Answers: always sound, and text only when no sound can be sent.\n${say("voice_sound_not_sent", "en")}`,
      );
    channel.push(from("/voice text"));
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}Answers: always text.`);
  });
});

describe("voice out", () => {
  const answerOf = (text: string): string => `answer to ${text}`;
  // The stand-in speaks the words it is given: the bytes that arrive are `sound:` and the words.
  const sounds = (): string[] =>
    channel.sounds().map((item) => Buffer.from(item.bytes).toString("utf8"));

  it("/voice audio: the answer to a typed text comes as sound, and its text is not sent", async () => {
    await start({ STAND_IN_TEXT: "unused" }, ["hear", "speak"]);
    channel.push(from("/voice audio"));
    await expect
      .poll(() => texts())
      .toContain(`${REPLY_PREFIX}Answers: always sound, and text only when no sound can be sent.`);
    channel.push(from("hello there"));
    await expect.poll(() => sounds()).toEqual([`sound:${answerOf("hello there")}`]);
    expect(channel.sounds()[0]?.mimetype).toBe("audio/ogg; codecs=opus");
    expect(texts()).not.toContain(`${REPLY_PREFIX}${answerOf("hello there")}`);
  });

  it("/voice text: no sound is made, and the answer is text", async () => {
    await start({ STAND_IN_TEXT: "unused" }, ["hear", "speak"]);
    channel.push(from("/voice text"));
    channel.push(from("hello there"));
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}${answerOf("hello there")}`);
    expect(channel.sounds()).toEqual([]);
    expect(heardLines().filter((line) => line.startsWith("say "))).toEqual([]);
  });

  it("/voice audio while the voice is off: the answer is text, and the note says no sound is sent", async () => {
    await start({ STAND_IN_TEXT: "unused" }, ["hear"]);
    channel.push(from("/voice audio"));
    await expect
      .poll(() => texts())
      .toContain(
        `${REPLY_PREFIX}Answers: always sound, and text only when no sound can be sent.\n${say("voice_sound_not_sent", "en")}`,
      );
    channel.push(from("hello there"));
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}${answerOf("hello there")}`);
    expect(channel.sounds()).toEqual([]);
  });

  it("when the speech program fails, the answer comes as text, and no sound is sent", async () => {
    await start({ STAND_IN_TEXT: "unused", STAND_IN_SAY: "fail" }, ["hear", "speak"]);
    channel.push(from("/voice audio"));
    await expect
      .poll(() => texts())
      .toContain(`${REPLY_PREFIX}Answers: always sound, and text only when no sound can be sent.`);
    channel.push(from("hello there"));
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}${answerOf("hello there")}`);
    expect(heardLines().filter((line) => line.startsWith("say "))).toHaveLength(1);
    expect(channel.sounds()).toEqual([]);
  });

  it("when the channel refuses the sound, the answer comes as text", async () => {
    await start({ STAND_IN_TEXT: "unused" }, ["hear", "speak"]);
    channel.refuseSounds(true);
    channel.push(from("/voice audio"));
    await expect
      .poll(() => texts())
      .toContain(`${REPLY_PREFIX}Answers: always sound, and text only when no sound can be sent.`);
    channel.push(from("hello there"));
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}${answerOf("hello there")}`);
    expect(channel.sounds()).toEqual([]);
  });

  it("the sound is gone from the temporary folder after its turn", async () => {
    await start({ STAND_IN_TEXT: "unused" }, ["hear", "speak"]);
    channel.push(from("/voice audio"));
    await expect
      .poll(() => texts())
      .toContain(`${REPLY_PREFIX}Answers: always sound, and text only when no sound can be sent.`);
    channel.push(from("hello there"));
    await expect.poll(() => sounds()).toHaveLength(1);
    await expect.poll(() => tmpFiles()).toEqual([]);
  });

  it("with both, the sound speaks the first line of the answer, and the text carries all of it", async () => {
    await start({ STAND_IN_TEXT: "first part\nsecond part", STAND_IN_LANGUAGE: "en" }, [
      "hear",
      "speak",
    ]);
    channel.push(voiceFrom());
    await expect.poll(() => sounds()).toEqual([`sound:${answerOf("first part")}`]);
    await expect
      .poll(() => texts())
      .toContain(`${REPLY_PREFIX}${answerOf("first part\nsecond part")}`);
    expect(sounds()).toHaveLength(1);
  });

  it("in auto, a spoken question is answered with sound and then text, its echo stays text, and a typed one is answered as text", async () => {
    await start({ STAND_IN_TEXT: "what is the status", STAND_IN_LANGUAGE: "en" }, [
      "hear",
      "speak",
    ]);
    channel.push(voiceFrom());
    await expect.poll(() => sounds()).toEqual([`sound:${answerOf("what is the status")}`]);
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}I heard: “what is the status”`);
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}${answerOf("what is the status")}`);
    channel.push(from("and now typed"));
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}${answerOf("and now typed")}`);
    expect(sounds()).toHaveLength(1);
  });

  it("the choice of a chat stays after a restart, also when the channel does not bring the choice again", async () => {
    await start({ STAND_IN_TEXT: "unused" }, ["hear", "speak"]);
    channel.push(from("/voice audio"));
    await expect
      .poll(() => texts())
      .toContain(`${REPLY_PREFIX}Answers: always sound, and text only when no sound can be sent.`);
    await running?.close();
    await channel.close();
    // A channel that knows nothing of the first one, as a real account that brings each message once.
    channel = await startFakeChannel();
    await start({ STAND_IN_TEXT: "unused" }, ["hear", "speak"]);
    channel.push(from("hello there"));
    await expect.poll(() => sounds()).toEqual([`sound:${answerOf("hello there")}`]);
    expect(texts()).toEqual([]);
  });

  it("a spoken question whose answer goes out after a restart is still answered with sound and text", async () => {
    let finish = (): void => undefined;
    const held = new Promise<void>((done) => {
      finish = done;
    });
    const spoken = { STAND_IN_TEXT: "what is the status", STAND_IN_LANGUAGE: "en" };
    await start(spoken, ["hear", "speak"], async (request) => {
      await held;
      return answerOf(request.text);
    });
    channel.push(voiceFrom());
    await expect.poll(() => texts()).toContain(`${REPLY_PREFIX}I heard: “what is the status”`);
    await expect
      .poll(async () => (await waitingRows(home.system, "inbound/whatsapp")).length)
      .toBe(1);
    await running?.close();
    await channel.close();
    channel = await startFakeChannel();
    await start(spoken, ["hear", "speak"]);
    await expect.poll(() => sounds()).toEqual([`sound:${answerOf("what is the status")}`]);
    await expect.poll(() => texts()).toEqual([`${REPLY_PREFIX}${answerOf("what is the status")}`]);
    finish();
  });

  it("a card is text, also in a chat that wants its answers as sound only: its code has to be read", async () => {
    await start({ STAND_IN_TEXT: "unused" }, ["hear", "speak"]);
    channel.push(from("/voice audio"));
    await expect
      .poll(() => texts())
      .toContain(`${REPLY_PREFIX}Answers: always sound, and text only when no sound can be sent.`);
    const card = await makeCard(home);
    await expect
      .poll(() => texts().filter((one) => one.includes(card.short_code)), { timeout: 5_000 })
      .toHaveLength(1);
    expect(sounds()).toEqual([]);
  });
});
