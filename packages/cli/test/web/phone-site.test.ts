/**
 * What the command line gives the page of a phone (plan H15 "Mobile"): the ears for a recording, on their real way from the page's server over the
 * switch of the owner to a voice program that is started, asked and ended; and how the messenger channel stands. The page itself is
 * tested in a browser.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Heard, PhoneStatus } from "@harness/bff/wire";
import { VOICE_FLAGS } from "@harness/gateways";
import { pluginFolder } from "@harness/gateways/whatsapp";
import { afterEach, expect, it } from "vitest";
import { Phone, typeWords } from "../../../bff/test/support/home.ts";
import { dataOf } from "../../../bff/test/support/web.ts";
import { setWhatsApp } from "../../../gateways/test/whatsapp/support.ts";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { type PageInside, pageInside } from "../support/page-inside.ts";
import { Workshop } from "../support/workshop.ts";

const SPEECH = fileURLToPath(
  new URL("../../../gateways/test/support/speech-stand-in.mjs", import.meta.url),
);
let shop: Workshop | undefined;
let page: PageInside | undefined;
afterEach(async () => {
  await page?.close();
  await shop?.close();
  await closeReplays();
  page = undefined;
  shop = undefined;
});

/** One second of a quiet tone, as the recorder of the page writes it: a WAV file with one channel of 16 bits. */
function tone(seconds: number): string {
  const rate = 16_000;
  const bytes = Buffer.alloc(44 + rate * seconds * 2);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(rate * seconds * 2, 40);
  for (let at = 0; at < rate * seconds; at += 1)
    bytes.writeInt16LE(Math.round(4_000 * Math.sin(at / 8)), 44 + at * 2);
  return bytes.toString("base64");
}

/** A paired phone, and the file in which the voice program writes that it was started and what it was asked. */
async function phoneWith(mode: string) {
  const opened = await Workshop.open();
  shop = opened;
  const mark = join(opened.at.home, "speech.log");
  // stands in: the speech program that the owner installs with its model (python/harness_voice). It hears the words that it is given.
  const APP_VOICE_PROGRAM = JSON.stringify({
    command: [process.execPath, SPEECH],
    env: {
      STAND_IN_MODE: mode,
      STAND_IN_TEXT: "Read the notes, please.",
      STAND_IN_LANGUAGE: "en",
      STAND_IN_MARK: mark,
    },
  });
  // A project folder of its own: the page belongs to one.
  await opened.scene([says(text("Έτοιμο."))]);
  const opening = await pageInside(opened, { env: { APP_VOICE_PROGRAM } });
  page = opening;
  const { words } = dataOf<{ words: string }>(
    await opening.owner.post("/devices/pair", { acts_for_owner: true }),
  );
  const paired = await typeWords(opening.server, opening.certificate, words, "phone");
  expect(paired.status, paired.text).toBe(201);
  const phone = new Phone(opening.server, opening.certificate, paired);
  const hear = async (sound: string): Promise<Heard> => {
    const answer = await phone.ask("POST", "/voice/transcribe", {
      command_id: randomUUID(),
      sound,
    });
    expect(answer.status, answer.text).toBe(200);
    return dataOf<Heard>(answer);
  };
  const asked = (): string => {
    try {
      return readFileSync(mark, "utf8");
    } catch {
      // intentionally ignored: a program that never started has written nothing, and that is the answer
      return "";
    }
  };
  return { shop: opened, page: opening, phone, hear, asked };
}

it("is heard by the voice program once the owner has turned the switch on, and by nobody before", async () => {
  const { shop, page: open, hear, asked } = await phoneWith("hear");
  // The switch is off until the owner turns it on: the program is not even started.
  expect(await hear(tone(1))).toEqual({ kind: "write", code: "ERR_VOICE_OFF" });
  expect(asked()).toBe("");
  await turnOn(shop);
  const heard = await hear(tone(1));
  expect(heard).toEqual({
    kind: "heard",
    text: "Read the notes, please.",
    language: "en",
    seconds: 2,
  });
  // The second recording goes to the same program, and the end of the page is the end of the program.
  await hear(tone(1));
  expect(asked().match(/started/g)).toHaveLength(1);
  expect(asked().match(/hear/g)).toHaveLength(2);
  const pid = Number(/started (\d+)/.exec(asked())?.[1]);
  await open.close();
  page = undefined;
  await expect.poll(() => isAlive(pid), { timeout: 10_000 }).toBe(false);
}, 120_000);

it("a program that fails, and a file that is no sound, say that the person writes", async () => {
  const { shop, hear } = await phoneWith("fail");
  await turnOn(shop);
  expect(await hear(tone(1))).toEqual({ kind: "write", code: "ERR_VOICE_FAILED" });
  const noSound = await hear(Buffer.from("this is no sound at all").toString("base64"));
  expect(noSound.kind).toBe("write");
}, 120_000);

it("the state of the messenger channel is the one of its switch, its account and its line, and names no number", async () => {
  const { shop, phone } = await phoneWith("hear");
  const channel = async () => (await phone.read<PhoneStatus>("/mobile/status")).channel;
  expect(await channel()).toBe("off");
  await setWhatsApp(shop.at.owner, true);
  expect(await channel()).toBe("not_paired");
  // stands in: what the channel keeps of a paired account, which only the owner can pair, and of its line.
  const folder = pluginFolder(shop.at.home);
  mkdirSync(join(folder, "session"), { recursive: true });
  const keep = (name: string, value: unknown) =>
    writeFileSync(join(folder, name), JSON.stringify(value));
  keep("session/creds.json", { account: {}, me: { id: "15555550199:1@s.whatsapp.net" } });
  expect(await channel()).toBe("waiting");
  keep("connection.json", { connected: true, pid: process.pid });
  expect(await channel()).toBe("connected");
  const status = await phone.ask("GET", "/mobile/status");
  expect(status.text).not.toContain("15555550199");
  // The program that had the line is gone, so there is none, whatever its file still says.
  keep("connection.json", { connected: true, pid: 2 ** 30 });
  expect(await channel()).toBe("waiting");
}, 120_000);

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // intentionally ignored: a signal to a program that has ended is refused, and that is the answer
    return false;
  }
}

async function turnOn(open: Workshop): Promise<void> {
  await open.at.owner.call("flags.set", {
    flag_id: VOICE_FLAGS.hear.flag_id,
    model_id: "*",
    value: { kind: "switch", value: true },
    default_value: { kind: "switch", value: false },
    proven_benefit: false,
  });
}
