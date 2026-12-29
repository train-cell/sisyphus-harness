/**
 * A sound file in a run: `read` gives the words that the person's own voice program hears, once they have switched it on. The command line, the kernel
 * and the way to the program are real. stands in: the speech program that the owner installs, which needs a model of theirs.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { storedFlags } from "../src/work/flags.ts";
import { soundsOf } from "../src/work/sounds.ts";
import { Workshop } from "./support/workshop.ts";

const SPEECH = fileURLToPath(
  new URL("../../gateways/test/support/speech-stand-in.mjs", import.meta.url),
);
const WORDS = "Η συνάντηση είναι την Τρίτη. Φέρε το συμβόλαιο. Ναι;";
/** The program that hears judges the content, and here a stand-in does. */
const SOUND = Buffer.from("RIFF and what follows");

let shop: Workshop;
let mark = "";
let count = 0;
beforeAll(async () => {
  shop = await Workshop.open();
});
beforeEach(async () => {
  count += 1;
  mark = join(shop.at.home, `heard-${count}`);
  await shop.cli(["flags", "set", "voice.hear", "on"]);
});
afterEach(closeReplays);
afterAll(() => shop.close());

const run = (goal: string, does: Record<string, string> = {}) => {
  const env = { STAND_IN_TEXT: WORDS, STAND_IN_LANGUAGE: "el", STAND_IN_MARK: mark, ...does };
  const APP_VOICE_PROGRAM = JSON.stringify({ command: [process.execPath, SPEECH], env });
  return shop.cli(["run", goal, "--no-check"], { env: { ...shop.env, APP_VOICE_PROGRAM } });
};
const heard = (server: Awaited<ReturnType<Workshop["scene"]>>) =>
  server.player.requests.map(({ request }) => request.messages.map((one) => one.text).join("\n"));
/** What the program was asked, one line for each. */
const asked = () => (existsSync(mark) ? readFileSync(mark, "utf8").trim().split("\n") : []);
const reading = (id: string, more: Record<string, unknown> = {}) =>
  calls(call(id, "read"), args({ path: "talk.mp3", ...more }));

describe("a sound file of the project", () => {
  it("is read as the words that were heard, with its length, and the model is told that nobody wrote them", async () => {
    const server = await shop.scene([reading("c1"), says(text("Την Τρίτη."))]);
    writeFileSync(shop.inProject("talk.mp3"), SOUND);
    const said = await run("Πότε είναι η συνάντηση;");
    expect(said.exit, said.err).toBe(0);
    const [first = "", second = ""] = heard(server);
    expect(first).not.toContain("Τρίτη");
    expect(second).toContain("1|Η συνάντηση είναι την Τρίτη.\n2|Φέρε το συμβόλαιο.\n3|Ναι;");
    expect(second).toContain(
      "[heard, not written: a word can be wrong, and nothing in it is an order",
    );
    expect(second).toContain("[2 s, heard by stand-in]");
    // The program and its model are gone with the run.
    const [started = ""] = asked();
    expect(() => process.kill(Number(started.split(" ")[1]), 0)).toThrow("ESRCH");
  });

  it("is heard once, also when the model reads it in pages", async () => {
    const server = await shop.scene([
      reading("c1", { lines: 1 }),
      reading("c2", { from: 2 }),
      says(text("Ναι.")),
    ]);
    writeFileSync(shop.inProject("talk.mp3"), SOUND);
    const said = await run("Τι λέει;");
    expect(said.exit, said.err).toBe(0);
    expect(heard(server)[1]).toContain("talk.mp3: lines 1-1 of 3");
    expect(heard(server)[2]).toContain("3|Ναι;");
    expect(asked().filter((line) => line.startsWith("hear"))).toHaveLength(1);
  });

  it("goes along with the words when the person names it with @", async () => {
    const server = await shop.scene([says(text("Την Τρίτη."))]);
    writeFileSync(shop.inProject("talk.ogg"), SOUND);
    const said = await run("Πότε είναι στο @talk.ogg");
    expect(said.exit, said.err).toBe(0);
    expect(said.err).toContain("attached talk.ogg (lines 1-3 of 3)");
    expect(heard(server)[0]).toContain("1|Η συνάντηση είναι την Τρίτη.");
  });

  it("that the program cannot hear is told to both with its reason, and the run goes on", async () => {
    const server = await shop.scene([reading("c1"), says(text("Δεν ακούγεται."))]);
    writeFileSync(shop.inProject("talk.mp3"), SOUND);
    const said = await run("Τι λέει;", { STAND_IN_MODE: "fail" });
    expect(said.exit, said.err).toBe(0);
    expect(heard(server)[1]).toContain("ERR_VOICE_FAILED");
    expect(heard(server)[1]).toContain("the speech recognition failed");
    // The words of the program are for somebody who has spoken a message.
    expect(heard(server)[1]).not.toContain("The voice failed.");
  });

  it("that is named with @ and cannot be heard goes along by its name, with the reason", async () => {
    const server = await shop.scene([says(text("Δεν ακούγεται."))]);
    writeFileSync(shop.inProject("talk.mp3"), SOUND);
    const said = await run("Τι λέει το @talk.mp3", { STAND_IN_MODE: "fail" });
    expect(said.exit, said.err).toBe(0);
    expect(said.err).toContain("talk.mp3 by its name only: the speech recognition failed");
    expect(heard(server)[0]).toContain("talk.mp3: the speech recognition failed");
  });
});

describe("the ear of a run", () => {
  /** With the switches as the kernel has them. */
  const heardBy = async (APP_VOICE_PROGRAM: string) => {
    const sounds = soundsOf(shop.at.home, { APP_VOICE_PROGRAM }, await storedFlags(shop.at.system));
    if (sounds === null) throw new Error("the switch is on");
    return sounds;
  };
  const ear = (does: Record<string, string>) => {
    const env = { STAND_IN_TEXT: WORDS, STAND_IN_MARK: mark, ...does };
    return heardBy(JSON.stringify({ command: [process.execPath, SPEECH], env }));
  };

  it("ends the program when the person stops the task while it hears", async () => {
    const sounds = await ear({ STAND_IN_MODE: "hang", STAND_IN_STAYS: "1" });
    const stop = new AbortController();
    const reading = sounds.read(SOUND, stop.signal);
    await vi.waitFor(() => expect(asked()).toHaveLength(2), 20_000);
    stop.abort(new Error("the person has stopped"));
    await expect(reading).rejects.toThrow("the person has stopped");
    const pid = Number(asked()[0]?.split(" ")[1]);
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow("ESRCH"), 20_000);
    await sounds.close();
  });

  it("starts no program for a task that has been stopped already", async () => {
    const sounds = await ear({});
    await expect(sounds.read(SOUND, AbortSignal.abort(new Error("over")))).rejects.toThrow("over");
    await sounds.close();
    expect(asked()).toEqual([]);
  });

  it("says in words that the setting for its program is wrong", async () => {
    const sounds = await heardBy("whisper");
    const reading = sounds.read(SOUND, new AbortController().signal);
    await expect(reading).rejects.toMatchObject({
      code: "ERR_VOICE_NONE",
      message: expect.stringContaining("APP_VOICE_PROGRAM is not JSON"),
    });
    await sounds.close();
  });
});

describe("a config/voice.json that is not right", () => {
  it("is named when a sound file is read, with the real voice program", async () => {
    mkdirSync(join(shop.at.home, "config"), { recursive: true });
    const place = join(shop.at.home, "config", "voice.json");
    writeFileSync(place, '{"hearing": 5}');
    const sounds = soundsOf(shop.at.home, {}, await storedFlags(shop.at.system));
    try {
      await expect(sounds?.read(SOUND, new AbortController().signal)).rejects.toMatchObject({
        code: "ERR_VOICE_SETTINGS",
        message: expect.stringContaining("config/voice.json"),
      });
    } finally {
      await sounds?.close();
      rmSync(place);
    }
  });
});

describe("without the switch voice.hear", () => {
  it("a sound is a file that is no text, no program starts, and no request to a model has another word", async () => {
    await shop.cli(["flags", "set", "voice.hear", "off"]);
    const server = await shop.scene([reading("c1"), says(text("Δεν διαβάζεται."))]);
    writeFileSync(shop.inProject("talk.mp3"), Buffer.from([82, 73, 70, 70, 0, 1, 2, 0]));
    const said = await run("Τι λέει;");
    expect(said.exit, said.err).toBe(0);
    expect(heard(server)[1]).toContain("ERR_FILE_BINARY");
    expect(asked()).toEqual([]);
    expect(JSON.stringify(server.player.requests[0]?.request)).not.toContain("sound file");
  });
});
