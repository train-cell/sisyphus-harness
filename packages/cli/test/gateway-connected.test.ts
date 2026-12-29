/**
 * The ports of the WhatsApp channel, connected by the `gateway` command itself (plan §13, function 3; the review of §13). Each test starts
 * the program as a process with a played transport on this computer and the real kernel, and gives it nothing else: a port that the
 * command does not connect shows here as nothing happening.
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { VOICE_FLAGS } from "@harness/gateways";
import { OPTIONAL_PORTS } from "@harness/gateways/whatsapp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { say } from "../../gateways/src/whatsapp/words.ts";
import { type FakeChannel, startFakeChannel } from "../../gateways/test/support/fake-channel.ts";
import { setWhatsApp } from "../../gateways/test/whatsapp/support.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { projectId } from "../src/work/project.ts";
import { Changes, SETTING, settingOf } from "./support/changes.ts";
import { startGatewayProcess } from "./support/gateway-process.ts";
import { Workshop, writes } from "./support/workshop.ts";

const OWNER = "15555550100";
const ASSISTANT = "15555550199";
const NUMBERS = { APP_WHATSAPP_OWNER: OWNER, APP_WHATSAPP_ACCOUNT: ASSISTANT };
const CHANGE = "cand-connected";

let shop: Workshop;
let channel: FakeChannel;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  // A project folder of its own: the gateway starts in one.
  await shop.scene([says(text("Γεια σου."))]);
  // stands in: the WhatsApp side of the channel, which only the owner may connect; it speaks the channel's own protocol on this computer.
  channel = await startFakeChannel();
});
afterAll(async () => {
  await channel.close();
  await shop.close();
  await closeReplays();
});

const OWNER_ID = `${OWNER}@s.whatsapp.net`;
const from = (text: string) => ({
  channel: "whatsapp",
  account: ASSISTANT,
  // A plain ID: the channel drops a message whose ID has a space in it, as a real WhatsApp ID never does.
  message_id: `WA-${Math.random().toString(36).slice(2)}`,
  sender_id: OWNER_ID,
  chat_id: OWNER_ID,
  chat_kind: "private",
  kind: "text",
  text,
  received_at: "2026-12-25T07:00:00Z",
});

/** A text that the owner types, in the owner's own chat. */
const ownerTextFrom = (text: string) => ({
  channel: "whatsapp",
  account: ASSISTANT,
  message_id: `WA-${Math.random().toString(36).slice(2)}`,
  sender_id: OWNER_ID,
  chat_id: OWNER_ID,
  chat_kind: "private",
  kind: "text",
  text,
  received_at: "2026-12-25T07:00:00Z",
});

const voiceFrom = (media_ref: string) => ({
  channel: "whatsapp",
  account: ASSISTANT,
  message_id: `WA-${Math.random().toString(36).slice(2)}`,
  sender_id: OWNER_ID,
  chat_id: OWNER_ID,
  chat_kind: "private",
  kind: "voice",
  media_ref,
  received_at: "2026-12-25T07:00:00Z",
});

describe("the ports of the channel, from the gateway command", () => {
  it("the owner's alert limits are read from the owner's file: a destination it names can be subscribed", async () => {
    // The owner's file of rules, in the folder of the plugin (mode 0600 in the real setup): one destination, for at most two days.
    const folder = join(shop.at.home, "gateways", "whatsapp");
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "owner.json"),
      JSON.stringify({ subscriptions: { destinations: ["15555550101"], max_days: 2 } }),
    );
    chmodSync(join(folder, "owner.json"), 0o600);
    await setWhatsApp(shop.at.owner, true);
    const subscriber = await startFakeChannel();
    try {
      const gateway = await startGatewayProcess(shop, {
        APP_GATEWAY_MODE: "mock",
        APP_WHATSAPP_MOCK_URL: subscriber.url,
        ...NUMBERS,
      });
      await gateway.first;
      subscriber.push(from("/subscribe 15555550101 2"));
      await expect
        .poll(() => subscriber.arrived().some((message) => message.text.includes("Alerts go to")), {
          timeout: 30_000,
        })
        .toBe(true);
      await gateway.stop();
    } finally {
      await subscriber.close();
    }
  });
});

/** The stand-in of the speech program: it hears the words that the test gives it, as the owner's program would hear the note. */
const SPEECH_STAND_IN = resolve(
  import.meta.dirname,
  "../../gateways/test/support/speech-stand-in.mjs",
);

describe("the ports of the channel, all connected by the command", () => {
  it("the gateway command connects every optional port of the channel: its report names exactly the ports of the package", async () => {
    await setWhatsApp(shop.at.owner, true);
    const ports = await startFakeChannel();
    try {
      const gateway = await startGatewayProcess(shop, {
        APP_GATEWAY_MODE: "mock",
        APP_WHATSAPP_MOCK_URL: ports.url,
        ...NUMBERS,
      });
      const report = (await gateway.first) as { whatsapp_ports?: string[] };
      // A port that the command does not connect is missing from the report, and the test is red.
      expect([...(report.whatsapp_ports ?? [])].sort()).toEqual([...OPTIONAL_PORTS].sort());
      await gateway.stop();
    } finally {
      await ports.close();
    }
  });
});

describe("the models of the owner, from the gateway command", () => {
  it("/models tells the last call of a model that has just worked, as the record of its run has it", async () => {
    await setWhatsApp(shop.at.owner, true);
    await shop.modelSays([says(text("Έγινε."))]);
    expect((await shop.cli(["run", "Πες κάτι"])).exit).toBe(0);
    const asked = await startFakeChannel();
    try {
      const gateway = await startGatewayProcess(shop, {
        APP_GATEWAY_MODE: "mock",
        APP_WHATSAPP_MOCK_URL: asked.url,
        ...NUMBERS,
      });
      asked.push(ownerTextFrom("/models"));
      // The played model answers in one piece, and such a call measures no speed.
      await expect
        .poll(() => asked.arrived().map((one) => one.text), { timeout: 30_000 })
        .toContainEqual(
          expect.stringMatching(/replay-model not measured \((?:just now|\d+ min ago)\)/u),
        );
      await gateway.stop();
    } finally {
      await asked.close();
    }
  });
});

describe("the models that the owner has set up, from the gateway command", () => {
  it("/models names them as the computer does, and a wrong file is called so", async () => {
    await setWhatsApp(shop.at.owner, true);
    await shop.modelSays([says(text("Έγινε."))]);
    const file = join(shop.at.home, "config", "models.json");
    const before = readFileSync(file, "utf8");
    const usual = (JSON.parse(before) as { default: string }).default;
    const asked = await startFakeChannel();
    try {
      const gateway = await startGatewayProcess(shop, {
        APP_GATEWAY_MODE: "mock",
        APP_WHATSAPP_MOCK_URL: asked.url,
        ...NUMBERS,
      });
      const heard = () => asked.arrived().map((one) => one.text);
      asked.push(ownerTextFrom("/models"));
      await expect
        .poll(heard, { timeout: 30_000 })
        .toContainEqual(expect.stringContaining(`${usual} (${say("model_usual", "en")})`));
      writeFileSync(file, "{ this is no JSON");
      asked.push(ownerTextFrom("/μοντέλα"));
      await expect
        .poll(heard, { timeout: 30_000 })
        .toContainEqual(expect.stringContaining("δεν διαβάζεται"));
      await gateway.stop();
    } finally {
      writeFileSync(file, before);
      await asked.close();
    }
  });
});

describe("the reminders of the owner, from the gateway command", () => {
  it("a yes that comes again is answered with the same words, and does not become a task", async () => {
    await setWhatsApp(shop.at.owner, true);
    const reminders = await startFakeChannel();
    try {
      const gateway = await startGatewayProcess(shop, {
        APP_GATEWAY_MODE: "mock",
        APP_WHATSAPP_MOCK_URL: reminders.url,
        ...NUMBERS,
      });
      await gateway.first;
      const yes = { ...from("yes"), message_id: "WA-yes-once" };
      reminders.push(from("remind me tomorrow at 9 to call mum"));
      await expect
        .poll(() => reminders.arrived().some((message) => message.text.includes("I understood")), {
          timeout: 60_000,
        })
        .toBe(true);
      reminders.push(yes);
      await expect
        .poll(() => reminders.arrived().some((message) => message.text.includes("Kept")), {
          timeout: 60_000,
        })
        .toBe(true);
      // The same message comes again, as a retry of the transport does. The outbox sends a reply with the same key once, so no second copy
      // goes out; a later message is answered, which shows the channel is still working after the copy.
      reminders.push(yes);
      reminders.push({ ...from("/status"), message_id: "WA-status-after-yes" });
      await expect
        .poll(() => reminders.arrived().some((message) => message.text.includes("Connections")), {
          timeout: 60_000,
        })
        .toBe(true);
      expect(reminders.arrived().filter((message) => message.text.includes("Kept")).length).toBe(1);
      await gateway.stop();
    } finally {
      await reminders.close();
    }
  });
});

describe("the sound and the text of one answer, from the gateway command", () => {
  it("a voice note gets both: its echo and its answer come as text, and the sound comes too, under its own ID", async () => {
    await setWhatsApp(shop.at.owner, true);
    for (const flag of [VOICE_FLAGS.hear, VOICE_FLAGS.speak])
      await shop.at.owner.call("flags.set", {
        flag_id: flag.flag_id,
        model_id: "*",
        value: { kind: "switch", value: true },
        default_value: { kind: "switch", value: false },
        proven_benefit: false,
      });
    const both = await startFakeChannel();
    try {
      await shop.scene([says(text("It is noon by the played clock."))]);
      both.media("note-both", new Uint8Array([4, 5, 6]));
      const gateway = await startGatewayProcess(shop, {
        APP_GATEWAY_MODE: "mock",
        APP_WHATSAPP_MOCK_URL: both.url,
        // stands in: the speech program that the owner installs (python/harness_voice); it hears and says the words it is given.
        APP_VOICE_PROGRAM: JSON.stringify({
          command: [process.execPath, SPEECH_STAND_IN],
          env: {
            STAND_IN_MODE: "hear",
            STAND_IN_TEXT: "tell me the time",
            STAND_IN_LANGUAGE: "en",
          },
        }),
        ...NUMBERS,
      });
      await gateway.first;
      both.push(voiceFrom("note-both"));
      // The echo and the answer are both text, and in `both` each comes with a sound as well. The text of the answer must not be lost to the
      // ID of its sound: two text replies arrive, and a sound arrives too.
      await expect
        .poll(() => both.arrived().filter((message) => message.text.startsWith("🤖")).length, {
          timeout: 90_000,
        })
        .toBeGreaterThanOrEqual(2);
      // One of them is the answer itself. A word that the core has given up is an answer in its own way, and it would prove nothing here.
      const texts = both.arrived().map((message) => message.text);
      expect(texts.join("\n")).toContain("It is noon by the played clock.");
      expect(texts.join("\n")).toContain("tell me the time");
      await expect.poll(() => both.sounds().length, { timeout: 90_000 }).toBeGreaterThan(0);
      await gateway.stop();
    } finally {
      await both.close();
    }
  });
});

describe("an audio-only answer, from the gateway command", () => {
  it("a chat in audio mode gets its answer as a sound only, and a restart does not send that answer again", async () => {
    await setWhatsApp(shop.at.owner, true);
    for (const flag of [VOICE_FLAGS.hear, VOICE_FLAGS.speak])
      await shop.at.owner.call("flags.set", {
        flag_id: flag.flag_id,
        model_id: "*",
        value: { kind: "switch", value: true },
        default_value: { kind: "switch", value: false },
        proven_benefit: false,
      });
    const audio = await startFakeChannel();
    const env = {
      APP_GATEWAY_MODE: "mock",
      APP_WHATSAPP_MOCK_URL: audio.url,
      // stands in: the speech program that the owner installs (python/harness_voice); it says the words it is given.
      APP_VOICE_PROGRAM: JSON.stringify({
        command: [process.execPath, SPEECH_STAND_IN],
        env: { STAND_IN_MODE: "hear", STAND_IN_TEXT: "/status", STAND_IN_LANGUAGE: "en" },
      }),
      ...NUMBERS,
    };
    try {
      // The core answers a free text (not a command: a command's answer is always text) with the words of this scene.
      await shop.scene([says(text("Καλημέρα σου."))]);
      const first = await startGatewayProcess(shop, env);
      await first.first;
      audio.push(ownerTextFrom("/voice audio"));
      await expect.poll(() => audio.arrived().length, { timeout: 60_000 }).toBeGreaterThan(0);
      const texts = audio.arrived().length;
      audio.push(ownerTextFrom("πες μου κάτι"));
      await expect.poll(() => audio.sounds().length, { timeout: 90_000 }).toBeGreaterThan(0);
      // The answer came as a sound: no text of it was sent after the mode was set.
      expect(audio.arrived().length).toBe(texts);
      const sounds = audio.sounds().length;
      await first.stop();
      // A restart: the answer is not sent again, as a sound or as text.
      const second = await startGatewayProcess(shop, env);
      await second.first;
      await new Promise((done) => setTimeout(done, 2_000));
      expect(audio.sounds().length).toBe(sounds);
      expect(audio.arrived().length).toBe(texts);
      // The choice of a chat stays over a restart, and the next tests use the same home and read their answers as text.
      audio.push(ownerTextFrom("/voice auto"));
      await expect.poll(() => audio.arrived().length, { timeout: 60_000 }).toBeGreaterThan(texts);
      await second.stop();
    } finally {
      await audio.close();
    }
  });
});

describe("the voice of the owner, from the gateway command", () => {
  it("a voice note of the owner is heard by the speech program, and the words it hears are answered", async () => {
    await setWhatsApp(shop.at.owner, true);
    await shop.at.owner.call("flags.set", {
      flag_id: VOICE_FLAGS.hear.flag_id,
      model_id: "*",
      value: { kind: "switch", value: true },
      default_value: { kind: "switch", value: false },
      proven_benefit: false,
    });
    const voice = await startFakeChannel();
    try {
      voice.media("note-1", new Uint8Array([1, 2, 3]));
      const gateway = await startGatewayProcess(shop, {
        APP_GATEWAY_MODE: "mock",
        APP_WHATSAPP_MOCK_URL: voice.url,
        // stands in: the speech program that the owner installs with its model (python/harness_voice). The stand-in hears the word that it is given.
        APP_VOICE_PROGRAM: JSON.stringify({
          command: [process.execPath, SPEECH_STAND_IN],
          env: {
            STAND_IN_MODE: "hear",
            STAND_IN_TEXT: "tell me the time",
            STAND_IN_LANGUAGE: "en",
          },
        }),
        ...NUMBERS,
      });
      await gateway.first;
      voice.push(voiceFrom("note-1"));
      await expect
        .poll(
          () =>
            voice.arrived().some((message) => message.text.includes("I heard: “tell me the time”")),
          {
            timeout: 60_000,
          },
        )
        .toBe(true);
      // Switched off at the computer while the gateway works: the next note is not heard any more.
      const off = await shop.cli(["flags", "set", VOICE_FLAGS.hear.flag_id, "off"]);
      expect(off.exit, off.err).toBe(0);
      voice.push(voiceFrom("note-2"));
      await expect
        .poll(() => voice.arrived().some(({ text }) => text.includes(say("voice_off", "en"))), {
          timeout: 60_000,
        })
        .toBe(true);
      await gateway.stop();
    } finally {
      await voice.close();
    }
  });
});

describe("the memory of the owner, from the gateway command", () => {
  it("a note that is refused is named by its code only: its words are in no line of the gateway and in no reply", async () => {
    // The mark stands in the title and in the text of the note. A refusal of the program may name the note; the gateway may not print it.
    const MARK = "ZQ-MARK-5520";
    await setWhatsApp(shop.at.owner, true);
    const remember = await startFakeChannel();
    try {
      const gateway = await startGatewayProcess(shop, {
        APP_GATEWAY_MODE: "mock",
        APP_WHATSAPP_MOCK_URL: remember.url,
        ...NUMBERS,
      });
      await gateway.first;
      remember.push(from(`/remember ${MARK} #noai la tajna sxedia`));
      await expect
        .poll(() => remember.arrived().some((message) => message.text.includes("not kept")), {
          timeout: 60_000,
        })
        .toBe(true);
      await gateway.stop();
      expect(gateway.said()).not.toContain(MARK);
      expect(remember.arrived().some((message) => message.text.includes(MARK))).toBe(false);
    } finally {
      await remember.close();
    }
  });

  it("the memory program is connected: /recall is answered by the memory itself, not by 'not built yet'", async () => {
    await setWhatsApp(shop.at.owner, true);
    const recall = await startFakeChannel();
    try {
      const gateway = await startGatewayProcess(shop, {
        APP_GATEWAY_MODE: "mock",
        APP_WHATSAPP_MOCK_URL: recall.url,
        ...NUMBERS,
      });
      await gateway.first;
      recall.push(from("/recall harbour"));
      await expect
        .poll(
          () => recall.arrived().some((message) => message.text.includes("memory of this project")),
          { timeout: 60_000 },
        )
        .toBe(true);
      await gateway.stop();
    } finally {
      await recall.close();
    }
  });
});

describe("the time zone of the owner, from the gateway command (reminders)", () => {
  it("a reminder is read in the owner's time zone from the owner's file, not in the zone of this computer", async () => {
    const folder = join(shop.at.home, "gateways", "whatsapp");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "owner.json"), JSON.stringify({ timezone: "Pacific/Auckland" }));
    chmodSync(join(folder, "owner.json"), 0o600);
    await setWhatsApp(shop.at.owner, true);
    const reminder = await startFakeChannel();
    try {
      const gateway = await startGatewayProcess(shop, {
        APP_GATEWAY_MODE: "mock",
        APP_WHATSAPP_MOCK_URL: reminder.url,
        ...NUMBERS,
      });
      await gateway.first;
      reminder.push(from("remind me tomorrow at 9 to call mum"));
      await expect
        .poll(
          () => reminder.arrived().some((message) => message.text.includes("Pacific/Auckland")),
          {
            timeout: 30_000,
          },
        )
        .toBe(true);
      await gateway.stop();
    } finally {
      await reminder.close();
    }
  });
});

describe("the ports of the channel, from the gateway command (cards)", () => {
  it("3 · review: a change that waits gets one card from the gateway, and 'diff' (English) and 'δες' (Greek) give the lines of the change", async () => {
    // A change of the harness that waits for the owner, in the real kernel: proposed, accepted and shadowed, as the review tests make it.
    const changes = await Changes.in(shop);
    await changes.propose(CHANGE, SETTING, settingOf(0.6, 900));
    await changes.decide(CHANGE, "accept");
    await changes.step("promotion.start_shadow", CHANGE, projectId(shop.root));
    await setWhatsApp(shop.at.owner, true);
    const gateway = await startGatewayProcess(shop, {
      APP_GATEWAY_MODE: "mock",
      APP_WHATSAPP_MOCK_URL: channel.url,
      ...NUMBERS,
    });
    expect(await gateway.first).toMatchObject({ channels: ["whatsapp"] });
    // The card of the change goes to the owner's own chat, from the program and not from the test.
    await expect
      .poll(() => channel.arrived().some((message) => message.text.includes("SIS-")), {
        timeout: 30_000,
      })
      .toBe(true);
    const card = channel.arrived().find((message) => message.text.includes("SIS-"))?.text ?? "";
    const id = /\[(SIS-\d+)\]/.exec(card)?.[1] ?? "";
    expect(id).not.toBe("");
    // The words are dated now: a word that is older than the card is refused.
    const asks: readonly [string, string][] = [
      [`diff ${id}`, `The lines of [${id}]`],
      [`δες ${id}`, `Οι γραμμές του [${id}]`],
    ];
    for (const [message, words] of asks) {
      channel.push({ ...from(message), received_at: new Date().toISOString() });
      await expect
        .poll(() => channel.arrived().some((item) => item.text.includes(words)), {
          timeout: 60_000,
        })
        .toBe(true);
    }
    await gateway.stop();
  });
});

describe("the owner's file, from the gateway command: only the owner may read it", () => {
  it("a file that others can read or write is refused at the start, and the gateway says which file it is", async () => {
    const folder = join(shop.at.home, "gateways", "whatsapp");
    mkdirSync(folder, { recursive: true });
    const file = join(folder, "owner.json");
    writeFileSync(file, JSON.stringify({ timezone: "Pacific/Auckland" }));
    // Mode 0646: the group can read it and the others can write it.
    chmodSync(file, 0o646);
    await setWhatsApp(shop.at.owner, true);
    const channel = await startFakeChannel();
    try {
      // The first line of the command's output is its answer: an error, and no start (no `api` in it).
      const gateway = await startGatewayProcess(shop, {
        APP_GATEWAY_MODE: "mock",
        APP_WHATSAPP_MOCK_URL: channel.url,
        ...NUMBERS,
      });
      expect(gateway.first).toMatchObject({
        error: { message: expect.stringContaining("owner.json is not right") },
      });
      expect(gateway.first).not.toHaveProperty("api");
      await gateway.stop();
    } finally {
      await channel.close();
    }
  });
});

describe("the numbers of the owner's file, checked at the start", () => {
  /** Writes the owner's file for the owner alone, starts the gateway, and returns its first answer. */
  async function firstAnswerWith(content: unknown): Promise<Record<string, unknown>> {
    const folder = join(shop.at.home, "gateways", "whatsapp");
    mkdirSync(folder, { recursive: true });
    const file = join(folder, "owner.json");
    writeFileSync(file, JSON.stringify(content));
    chmodSync(file, 0o600);
    await setWhatsApp(shop.at.owner, true);
    const channel = await startFakeChannel();
    try {
      const gateway = await startGatewayProcess(shop, {
        APP_GATEWAY_MODE: "mock",
        APP_WHATSAPP_MOCK_URL: channel.url,
        ...NUMBERS,
      });
      await gateway.stop();
      return gateway.first;
    } finally {
      await channel.close();
    }
  }

  it("a destination that is a word, not a number, is refused at the start: the answer names the file and the rule", async () => {
    const first = await firstAnswerWith({
      subscriptions: { destinations: ["vacation"], max_days: 2 },
    });
    expect(first).toMatchObject({
      error: { message: expect.stringContaining("owner.json is not right") },
    });
    expect(first).not.toHaveProperty("api");
  });

  it("the same destination written twice, in two spellings, is refused: it is one number", async () => {
    const first = await firstAnswerWith({
      subscriptions: { destinations: ["+1 555 555 0101", "15555550101"], max_days: 2 },
    });
    expect(first).toMatchObject({
      error: { message: expect.stringContaining("a number twice") },
    });
    expect(first).not.toHaveProperty("api");
  });

  it("an alias whose value is no number is refused at the start", async () => {
    const first = await firstAnswerWith({ aliases: { "lid:42": "not a number" } });
    expect(first).toMatchObject({
      error: { message: expect.stringContaining("owner.json is not right") },
    });
    expect(first).not.toHaveProperty("api");
  });

  it("a destination written with signs around the digits is accepted: the gateway starts", async () => {
    const first = await firstAnswerWith({
      subscriptions: { destinations: ["+1 555-555-0101"], max_days: 2 },
    });
    expect(first).toHaveProperty("api");
  });
});

/**
 * The six functions of plan §13, each through the process: a played transport, the real kernel, a played model and a played speech program.
 * The cases of a function are one Greek and one English where the owner's message has a Greek form. The slash commands of functions 4 and 6
 * have a Greek name beside the English one (seventh brief point 7), so each of them has two English and two Greek cases.
 */
interface SixCase {
  readonly name: string;
  /** Before the program starts: a scene of the model, the voice flags, the owner's file. */
  readonly prepare?: (phone: FakeChannel) => Promise<void>;
  readonly env?: Record<string, string>;
  readonly input: Record<string, unknown>;
  /** Text that must arrive in the owner's chat. */
  readonly words: string;
}

const SIX_FUNCTIONS: readonly SixCase[] = [
  {
    name: "1 · coding, English: the text starts a run, and the answer tells what was done",
    prepare: async () => {
      await shop.scene([writes("b.txt", "two\n"), says(text("Written b.txt."))]);
    },
    input: from("Fix b.txt, please"),
    words: "Written b.txt.",
  },
  {
    name: "1 · coding, Greek: the text starts a run, and the answer comes back in Greek",
    prepare: async () => {
      await shop.scene([writes("b.txt", "δύο\n"), says(text("Έγραψα το b.txt."))]);
    },
    input: from("Φτιάξε το b.txt, σε παρακαλώ"),
    words: "Έγραψα το b.txt.",
  },
  {
    name: "2 · voice note, English: the speech program hears it and the words come back",
    prepare: voiceCase,
    env: speechEnv("tell me the time", "en"),
    input: voiceFrom("note-1"),
    words: "tell me the time",
  },
  {
    name: "2 · voice note, Greek: the speech program hears it and the words come back",
    prepare: voiceCase,
    env: speechEnv("πες μου την ώρα", "el"),
    input: voiceFrom("note-1"),
    words: "πες μου την ώρα",
  },
  {
    name: "4 · alerts, English: a destination of the owner's file is subscribed",
    prepare: async () => {
      alertsFile(["15555550101"]);
    },
    input: from("/subscribe 15555550101 2"),
    words: "Alerts go to 15555550101",
  },
  {
    name: "4 · alerts, English: a destination that the owner's file does not name is refused",
    prepare: async () => {
      alertsFile(["15555550101"]);
    },
    input: from("/subscribe 15555550102 2"),
    words: "This number is not one that the owner has allowed for alerts.",
  },
  {
    name: "5 · memory, English: /recall is answered by the memory program",
    input: from("/recall harbour"),
    words: "memory of this project",
  },
  {
    name: "5 · reminder, Greek: the reminder is read in the owner's time zone",
    prepare: async () => {
      const folder = join(shop.at.home, "gateways", "whatsapp");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "owner.json"), JSON.stringify({ timezone: "Pacific/Auckland" }));
      chmodSync(join(folder, "owner.json"), 0o600);
    },
    input: from("Θύμισέ μου αύριο στις 9 να πάρω τη μαμά"),
    words: "Pacific/Auckland",
  },
  {
    name: "6 · computer status, English: /status gives the connections, memory and approvals",
    input: from("/status"),
    words: "Connections",
  },
  {
    name: "6 · computer status, English: /models says which models are set up, by the name that a task gives",
    input: from("/models"),
    words: "Models set up: replay/replay-model (",
  },
  {
    name: "4 · alerts, Greek: /εγγραφή subscribes a destination of the owner's file",
    prepare: async () => {
      alertsFile(["15555550101"]);
    },
    input: from("/εγγραφή 15555550101 2"),
    words: "Οι ειδοποιήσεις πηγαίνουν στο 15555550101",
  },
  {
    name: "4 · alerts, Greek: a name in capitals without accents is read, and a number the owner does not allow is refused",
    prepare: async () => {
      alertsFile(["15555550101"]);
    },
    input: from("/ΕΓΓΡΑΦΗ 15555550102 2"),
    words: "Αυτός ο αριθμός δεν είναι από αυτούς που έχει επιτρέψει ο ιδιοκτήτης",
  },
  {
    name: "6 · computer status, Greek: /κατάσταση gives the connections",
    input: from("/κατάσταση"),
    words: "Συνδέσεις",
  },
  {
    name: "6 · computer status, Greek: /ΜΟΝΤΕΛΑ says which models are set up",
    input: from("/ΜΟΝΤΕΛΑ"),
    words: "Μοντέλα που έχεις ρυθμίσει: replay/replay-model (",
  },
];

describe("the six functions, through the gateway process", () => {
  it.each(SIX_FUNCTIONS.map((one) => [one.name, one] as const))(
    "%s",
    async (_name, one) => {
      await setWhatsApp(shop.at.owner, true);
      const phone = await startFakeChannel();
      try {
        await one.prepare?.(phone);
        const gateway = await startGatewayProcess(shop, {
          APP_GATEWAY_MODE: "mock",
          APP_WHATSAPP_MOCK_URL: phone.url,
          ...NUMBERS,
          ...one.env,
        });
        await gateway.first;
        phone.push(one.input);
        await expect
          .poll(() => phone.arrived().some((message) => message.text.includes(one.words)), {
            timeout: 120_000,
          })
          .toBe(true);
        await gateway.stop();
      } finally {
        await phone.close();
      }
    },
    150_000,
  );
});

/** The speech stand-in hears the words that it is given, in the language that it is given. */
function speechEnv(words: string, language: "en" | "el"): Record<string, string> {
  return {
    APP_VOICE_PROGRAM: JSON.stringify({
      command: [process.execPath, SPEECH_STAND_IN],
      env: { STAND_IN_MODE: "hear", STAND_IN_TEXT: words, STAND_IN_LANGUAGE: language },
    }),
  };
}

/** The owner has the voice switch for hearing on, and the note is on the channel. */
async function voiceCase(phone: FakeChannel): Promise<void> {
  phone.media("note-1", new Uint8Array([1, 2, 3]));
  await shop.at.owner.call("flags.set", {
    flag_id: VOICE_FLAGS.hear.flag_id,
    model_id: "*",
    value: { kind: "switch", value: true },
    default_value: { kind: "switch", value: false },
    proven_benefit: false,
  });
}

/** The owner's file with the destinations that alerts may go to, for at most two days. */
function alertsFile(destinations: readonly string[]): void {
  const folder = join(shop.at.home, "gateways", "whatsapp");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "owner.json"),
    JSON.stringify({ subscriptions: { destinations, max_days: 2 } }),
  );
  chmodSync(join(folder, "owner.json"), 0o600);
}
