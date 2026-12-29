/**
 * Speaking in the terminal (plan §13, H9): `/speak` and its key begin and end a recording, the local voice program hears it, and the words land in
 * the line. The microphone and the voice program with its model are played (`played-microphone.mjs`, `speech-stand-in.mjs`): no test hears a person.
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { record, recorderOf } from "../../src/work/recording.ts";
import { Workshop } from "../support/workshop.ts";
import { Opened, until } from "./support/desk.ts";
import { type Given, pause, Terminal } from "./support/pty.ts";
import { KEY } from "./support/virtual.ts";

vi.setConfig({ testTimeout: 60_000 });
const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const SPEECH = at("../../../gateways/test/support/speech-stand-in.mjs");
const MICROPHONE = at("../support/played-microphone.mjs");
let shop: Workshop;
const open: (() => Promise<unknown>)[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
const marks = () =>
  [join(shop.at.home, "speech.log"), join(shop.at.home, "microphone.log")] as const;
const written = (which: 0 | 1) =>
  existsSync(marks()[which]) ? readFileSync(marks()[which], "utf8") : "";
beforeEach(async () => {
  for (const mark of marks()) rmSync(mark, { force: true });
  rmSync(join(shop.at.home, "config/terminal.json"), { force: true });
  await hears(true);
});
afterEach(async () => {
  for (const close of open.splice(0)) await close();
  await closeReplays();
});
afterAll(() => shop.close());

const pidsIn = (log: string) =>
  [...log.matchAll(/^started (\d+)$/gmu)].map(([, pid]) => Number(pid));
const isThere = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    // intentionally ignored: that is how the system says that there is no such program
    return false;
  }
};
const hears = (value: boolean) =>
  shop.at.owner.call("flags.set", {
    ...{ flag_id: "voice.hear", model_id: "*", value: { kind: "switch", value } },
    ...{ default_value: { kind: "switch", value: false }, proven_benefit: false },
  });
const voices = (heard: string, parts: readonly string[], more: Record<string, string> = {}) => ({
  HARNESS_RECORD_PROGRAM: JSON.stringify([process.execPath, MICROPHONE, marks()[1], ...parts]),
  APP_VOICE_PROGRAM: JSON.stringify({
    command: [process.execPath, SPEECH],
    env: { STAND_IN_TEXT: heard, STAND_IN_LANGUAGE: "el", STAND_IN_MARK: marks()[0], ...more },
  }),
});
async function fresh(env: Record<string, string>): Promise<Opened> {
  const one = new Opened(shop, { env });
  open.push(async () => {
    await one.desk.close(5_000);
    await one.kernel.close();
  });
  await one.desk.open();
  return one;
}
const start = (given: Given): Terminal => {
  const terminal = new Terminal(shop, given);
  open.push(() => terminal.close());
  return terminal;
};

describe("speaking in the terminal", () => {
  it("lets the words land in the line on the real screen, where the person reads and sends them", async () => {
    const server = await shop.scene([says(text("Διαβάστηκε."))]);
    const on = start({ env: voices("Διάβασε το αρχείο a.txt", ["tone:2", "silence:1"]) });
    await on.sees("no run yet");
    on.type("Παρακαλώ: ", "\u0014");
    await on.sees("it listens");
    await on.sees("Ctrl-T ends");
    on.save("speak");
    on.type("\u0014");
    await on.sees("Παρακαλώ: Διάβασε το αρχείο a.txt");
    // Nobody has sent anything yet.
    expect(server.player.requests).toHaveLength(0);
    expect(written(1)).toContain("ended by the program");
    on.type(KEY.enter);
    await on.sees("Διαβάστηκε.");
    expect(JSON.stringify(server.player.requests[0])).toContain(
      "Παρακαλώ: Διάβασε το αρχείο a.txt",
    );
  });

  it("opens no microphone while voice.hear is off, and says how it is turned on", async () => {
    await hears(false);
    const one = await fresh(voices("κάτι", ["tone:2"]));
    await one.desk.submit("/speak");
    expect(one.lines.at(-1)).toContain("flags set voice.hear on");
    expect([written(0), written(1)]).toEqual(["", ""]);
  });

  it("opens none either when nothing on this computer could understand it", async () => {
    // The real program, in a home without any engine.
    const { APP_VOICE_PROGRAM: _none, ...env } = voices("κάτι", ["tone:2"]);
    const one = await fresh(env);
    await one.desk.submit("/speak");
    expect(one.lines.at(-1)).toMatch(/config\/voice\.json/u);
    expect(written(1)).toBe("");
  });

  it("ends by itself after 15 seconds of silence, and after two minutes", async () => {
    const quiet = ["silence:3", "tone:1", "silence:14", "tone:1", "silence:40"];
    const one = await fresh(voices("πρώτα", quiet));
    await one.desk.submit("/speak");
    await until(() => one.givenBack.length === 1);
    expect(one.givenBack).toEqual(["πρώτα"]);
    const secondsOf = async (parts: readonly string[]) => {
      const command = [process.execPath, MICROPHONE, marks()[1], ...parts] as const;
      const recorded = await record(command, {}).over;
      return recorded.kind === "sound" ? [recorded.seconds, recorded.wav.length] : recorded;
    };
    // The silence around the words is not given to the program: a model hears words in it that nobody has said.
    expect(await secondsOf(quiet)).toEqual([17, 44 + 17 * 32_000]);
    expect(await secondsOf(["tone:500"])).toEqual([120, 44 + 120 * 32_000]);
  });

  it("says so when it was silent all the time, and asks no program", async () => {
    const one = await fresh(voices("κάτι που κανείς δεν είπε", ["silence:40"]));
    await one.desk.submit("/speak");
    await until(() => one.lines.some((line) => line.includes("only silence")));
    expect(written(0)).not.toContain("hear");
    expect(one.givenBack).toEqual([]);
  });

  it("drops the recording with Esc and stops no task with it", async () => {
    let go: () => void = () => undefined;
    const held = new Promise<void>((done) => {
      go = done;
    });
    // The answer has no end until then, so the task works all the time.
    await shop.scene([says(text("Αρχή."), text(" Τέλος.", 1))], { sleep: () => held });
    const on = start({ env: voices("κάτι", ["tone:2"]) });
    await on.sees("nothing works and nothing waits");
    on.type("Κάνε κάτι\r");
    await on.sees("Αρχή.");
    on.type("\u0014");
    await on.sees("it listens");
    on.type(KEY.esc);
    await on.sees("dropped");
    await on.seesNot("it listens");
    expect(on.text).toContain("Esc stops");
    expect(on.text).not.toContain("stopping");
    go();
    await on.sees("Τέλος.");
    expect(written(0)).not.toContain("hear");
  });

  it("closes the microphone when the person leaves while it listens", async () => {
    const one = await fresh(voices("κάτι", ["tone:2"]));
    await one.desk.submit("/speak");
    const [recorder = 0] = pidsIn(written(1));
    expect(isThere(recorder)).toBe(true);
    await one.desk.close(5_000);
    await until(() => !isThere(recorder));
  });

  it.each([
    ["the program is put to sleep", "\u001a"],
    ["the person writes in their own editor", "\u0007"],
  ])("closes the microphone when %s while it listens", async (_when, key) => {
    const env = { ...voices("κάτι", ["tone:2"]), VISUAL: "", EDITOR: "/usr/bin/true" };
    const on = start({ env });
    // The tests before this one have left runs in the project.
    await on.sees("nothing works and nothing waits");
    on.type("\u0014");
    await on.sees("it listens");
    const [recorder = 0] = pidsIn(written(1));
    expect(isThere(recorder)).toBe(true);
    on.type(key);
    await until(() => !isThere(recorder));
    await on.seesNot("it listens");
    expect(written(0)).not.toContain("hear");
  });

  it("gives a heard text no way to be a command", async () => {
    const one = await fresh(voices("  !rm -rf /\u001b[31m x\nδύο", ["tone:1", "end"]));
    await one.desk.submit("/speak");
    await until(() => one.givenBack.length === 1);
    expect(one.givenBack[0]).toMatch(/^rm -rf \//u);
    expect(one.givenBack[0]).not.toMatch(/[\p{Cc}]/u);
  });

  it.each([
    ["the microphone", ["fail"], {}, /Input\/output error/u],
    ["the voice program", ["tone:1", "end"], { STAND_IN_MODE: "fail" }, /The voice failed/u],
  ])(
    "says one sentence when %s fails, and the next try begins anew",
    async (_who, parts, more, says) => {
      const one = await fresh(voices("κάτι", parts, more));
      for (const count of [1, 2]) {
        await one.desk.submit("/speak");
        await until(() => one.lines.filter((line) => says.test(line)).length === count);
      }
      expect(one.lines.join("\n")).not.toContain("\u001b");
    },
  );

  it.each([
    ["a fault", ["tone:1", "end"], "fail", 1],
    ["its words", ["tone:1", "end"], "hear", 0],
    ["Esc", ["tone:2"], "hear", 1],
  ])(
    "begins anew right after %s, while the program of the last one is still leaving",
    async (what, parts, mode, said) => {
      const more = { STAND_IN_MODE: mode, STAND_IN_STAYS: "1" };
      const one = await fresh(voices("κάτι", parts, more));
      const { speech } = one.desk;
      await one.desk.submit("/speak");
      if (what === "Esc") speech.drop();
      await until(() => speech.now === null);
      expect(one.lines.filter((line) => /failed|dropped/u.test(line))).toHaveLength(said);
      const [first = 0] = pidsIn(written(0));
      expect(isThere(first)).toBe(true);
      // No key of a person is lost because something of the harness is not tidy yet.
      await one.desk.submit("/speak");
      expect(pidsIn(written(1))).toHaveLength(2);
      if (what !== "Esc") return;
      // The end of the first one takes nothing from the second.
      await until(() => !isThere(first));
      expect(speech.now?.phase).toBe("listens");
      expect(one.givenBack).toEqual([]);
    },
  );

  it("goes with --plain and --reader: Enter ends it, and only the word yes sends what was heard", async () => {
    const server = await shop.scene([says(text("Ορίστε."))]);
    const on = start({ words: ["--reader"], env: voices("Τι έχει το a.txt;", ["tone:2"]) });
    await on.hears("last: ");
    on.type("/speak\n");
    await on.hears("It listens.");
    on.type("\n");
    await on.hears("heard: Τι έχει το a.txt;");
    on.type("\n");
    await on.hears("It is dropped.");
    await pause(300);
    expect(server.player.requests).toHaveLength(0);
    const times = (words: string) => on.screen.raw.split(words).length - 1;
    on.type("/speak\n");
    await until(() => times("It listens.") === 2);
    on.type("\n");
    await until(() => times("heard: ") === 2);
    on.type("yes\n");
    await on.hears("Ορίστε.");
    expect(JSON.stringify(server.player.requests[0])).toContain("Τι έχει το a.txt;");
  });

  it("speaks Greek, and refuses over ssh", async () => {
    const one = await fresh({
      ...voices("κάτι", ["tone:1"]),
      LANG: "el_GR.UTF-8",
      SSH_TTY: "/dev/x",
    });
    await one.desk.submit("/speak");
    expect(one.lines.at(-1)).toContain("μικρόφωνο");
    expect(written(1)).toBe("");
  });

  it("takes only programs of the system, by their whole path", () => {
    const found = (platform: NodeJS.Platform, there: readonly string[]) =>
      recorderOf({}, platform, (path) => there.includes(path));
    expect(found("darwin", ["/opt/homebrew/bin/ffmpeg"])?.[0]).toBe("/opt/homebrew/bin/ffmpeg");
    expect(found("linux", ["/usr/bin/arecord", "/usr/bin/parec"])?.[0]).toBe("/usr/bin/arecord");
    expect(found("linux", [])).toBeNull();
    expect(recorderOf({ HARNESS_RECORD_PROGRAM: "" }, "darwin", () => true)).toBeNull();
  });
});
