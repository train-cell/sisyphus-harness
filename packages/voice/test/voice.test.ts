import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  answerMode,
  VOICE_FLAGS,
  Voice,
  VoiceFlags,
  VoiceModes,
  VoiceProgram,
} from "../src/index.ts";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const fake = fileURLToPath(new URL("./support/fake-program.mjs", import.meta.url));
const open: VoiceProgram[] = [];
const folders: string[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((program) => program.close()));
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const flags = (...on: (keyof typeof VOICE_FLAGS)[]) =>
  new VoiceFlags(
    on.map((name) => ({
      flag_id: VOICE_FLAGS[name].flag_id,
      model_id: "*",
      value: { kind: "switch", value: true },
    })) as unknown as ConstructorParameters<typeof VoiceFlags>[0],
  );

const start = (command: readonly [string, ...string[]], deadlineMs = 20_000, env = {}) => {
  const program = new VoiceProgram({ command, deadlineMs, env });
  open.push(program);
  return program;
};

/** The real Python program on a home of its own. */
const real = (settings?: object) => {
  const home = mkdtempSync(join(tmpdir(), "voice-"));
  folders.push(home);
  mkdirSync(join(home, "config"));
  if (settings !== undefined)
    writeFileSync(join(home, "config", "voice.json"), JSON.stringify(settings));
  const python = join(root, ".venv/bin/python");
  const program = start([python, "-m", "harness_voice", "--app-home", home], 20_000, {
    PYTHONPATH: join(root, "python"),
  });
  return { home, program };
};

/** A second of a hum, as WAV. */
const tone = (): Uint8Array => {
  const code =
    "import sys; sys.path.insert(0, 'python'); from tests.harness_voice.voice_support import tone; sys.stdout.buffer.write(tone())";
  return new Uint8Array(execFileSync(join(root, ".venv/bin/python"), ["-c", code], { cwd: root }));
};

describe("the program", () => {
  it("leaves nothing beside its own code", async () => {
    const own = mkdtempSync(join(tmpdir(), "voice-code-"));
    folders.push(own);
    cpSync(join(root, "python/harness_voice"), join(own, "harness_voice"), {
      recursive: true,
      filter: (path) => !path.endsWith("__pycache__"),
    });
    const python = join(root, ".venv/bin/python");
    const paths = [own, join(root, "python")].join(delimiter);
    const command = [python, "-m", "harness_voice", "--app-home", own] as const;
    const voice = new Voice({
      program: start(command, 20_000, { PYTHONPATH: paths }),
      flags: flags("hear"),
    });
    expect(await voice.hear(tone(), true)).toMatchObject({ kind: "write", code: "ERR_VOICE_NONE" });
    expect(readdirSync(join(own, "harness_voice"))).not.toContain("__pycache__");
  });
});

describe("a voice note", () => {
  it("is asked for in writing while the flag is off, and no program starts", async () => {
    const voice = new Voice({ program: start(["/nowhere/at/all"]), flags: VoiceFlags.allOff() });
    // From a messenger, and from the computer itself.
    for (const fromChannel of [true, false]) {
      const answer = await voice.hear(new Uint8Array(3), fromChannel);
      expect(answer).toMatchObject({ kind: "write", code: "ERR_VOICE_OFF" });
    }
    expect(await voice.reply("Έτοιμο", "audio", true)).toEqual({ text: "Έτοιμο" });
  });

  it("is asked for in writing when no model is there, in both languages, and leaves no file", async () => {
    const { home, program } = real();
    const voice = new Voice({ program, flags: flags("hear") });
    const answer = await voice.hear(tone(), true);
    expect(answer).toMatchObject({ kind: "write", code: "ERR_VOICE_NONE" });
    if (answer.kind !== "write") return;
    expect(answer.reason).toContain("Γράψε το μήνυμα.");
    expect(answer.reason).toContain("Please write the message.");
    expect(await voice.hear(new Uint8Array([1, 2, 3]), true)).toMatchObject({
      code: "ERR_VOICE_FILE",
    });
    expect(readdirSync(join(home, "plugins/voice/tmp"))).toEqual([]);
  });

  it("becomes a request in the words of the speaker, which are shown before anything is changed", async () => {
    const { home, program } = real({ hearing: [] });
    const stand = join(root, "python/tests/harness_voice/stand_in.py");
    writeFileSync(
      join(home, "model.json"),
      JSON.stringify({ say: "Μην σβήσεις το αρχείο config.toml" }),
    );
    await program.close();
    // The program name is no setting, so the test gives it to the class before the worker begins.
    const code = `import sys\nfrom harness_voice import hearing\nfrom harness_voice.worker import main\nhearing.WhisperCpp.__init__.__defaults__ = (${JSON.stringify(stand)}, 'whisper.cpp')\nsys.exit(main())`;
    writeFileSync(
      join(home, "config/voice.json"),
      JSON.stringify({ hearing: [{ kind: "whisper.cpp", model: join(home, "model.json") }] }),
    );
    const python = join(root, ".venv/bin/python");
    const ears = start([python, "-c", code, "--app-home", home], 20_000, {
      PYTHONPATH: join(root, "python"),
    });
    const voice = new Voice({ program: ears, flags: flags("hear") });
    const heard = await voice.hear(tone(), true);
    expect(heard).toEqual({
      kind: "heard",
      text: "Μην σβήσεις το αρχείο config.toml",
      language: "el",
      seconds: 1,
      by: "whisper.cpp",
      echo: "Άκουσα: «Μην σβήσεις το αρχείο config.toml»",
    });
    if (heard.kind !== "heard") return;
    const yes = { how: "button", text: heard.text } as const;
    for (const toolClass of ["read", "search"] as const) {
      expect(Voice.mustShowFirst(heard, null, toolClass)).toBe(false);
    }
    for (const toolClass of ["edit", "shell", "test", "network", "mcp", "memory"] as const) {
      expect(Voice.mustShowFirst(heard, null, toolClass)).toBe(true);
      expect(Voice.mustShowFirst(heard, yes, toolClass)).toBe(false);
      expect(Voice.mustShowFirst(null, null, toolClass)).toBe(false);
      // A yes that was heard can be misheard too, and a yes to other words is none to these.
      expect(Voice.mustShowFirst(heard, { ...yes, how: "voice" }, toolClass)).toBe(true);
      expect(Voice.mustShowFirst(heard, { ...yes, text: "Σβήσε το αρχείο" }, toolClass)).toBe(true);
    }
  });

  it("that is too large is refused at once, and no program starts", async () => {
    const voice = new Voice({ program: start(["/nowhere/at/all"]), flags: flags("hear") });
    const answer = await voice.hear(new Uint8Array(25 * 1024 * 1024 + 1), true);
    expect(answer).toMatchObject({ kind: "write", code: "ERR_VOICE_LONG" });
  });
});

describe("an answer", () => {
  const speaking = (deadlineMs?: number) =>
    new Voice({ program: start([process.execPath, fake], deadlineMs), flags: flags("speak") });

  it("comes as sound when the chat wants it, and always as text", async () => {
    const voice = speaking();
    expect(await voice.reply("ναι", "auto", false)).toEqual({ text: "ναι" });
    expect(await voice.reply("ναι", "text", true)).toEqual({ text: "ναι" });
    for (const [mode, cameAsVoice] of [
      ["auto", true],
      ["audio", false],
    ] as const) {
      const { text, sound } = await voice.reply("ναι", mode, cameAsVoice);
      expect(text).toBe("ναι");
      expect(sound?.form).toBe("ogg");
      expect(Buffer.from(sound?.data ?? []).toString()).toBe("ναι");
    }
  });

  it("stays text when the program fails, and the next answer has a new program", async () => {
    const voice = speaking(3_000);
    // `null` is JSON too, and it must not take the host with it.
    for (const fault of ["crash", "hang", "garbage", "null", "empty", "bare"]) {
      const reply = await voice.reply(fault, "audio", false);
      expect(reply).toEqual({
        text: fault,
        note: "The voice does not work now. The answer stays text.",
      });
      expect((await voice.reply("ok", "audio", false)).sound?.form).toBe("ogg");
    }
    expect((await voice.reply("stranger", "audio", false)).sound?.data).toEqual(
      new Uint8Array([1, 2]),
    );
    // A request that the program could not read gets its answer without a name, and at once.
    expect(await voice.reply("nameless", "audio", false)).toEqual({ text: "nameless", note: "no" });
  });

  it("is spoken for a page that asks for it, in the form that it plays, or the code says why not", async () => {
    const voice = speaking();
    const said = async (form?: "wav") => {
      const answer = await voice.speak("ναι", form);
      return answer.kind === "sound"
        ? [answer.sound.form, Buffer.from(answer.sound.data).toString()]
        : answer;
    };
    expect(await said()).toEqual(["ogg", "ναι"]);
    expect(await said("wav")).toEqual(["wav", "ναι"]);
    expect(await voice.speak("nameless")).toEqual({
      ...{ kind: "text", code: "ERR_VOICE_REQUEST", note: "no" },
    });
    const off = new Voice({ program: start(["/nowhere/at/all"]), flags: flags("hear") });
    expect(await off.speak("ναι")).toEqual({ kind: "text", code: "ERR_VOICE_OFF" });
  });

  it("says when another voice speaks than the one that was wanted first", async () => {
    const reply = await speaking().reply("other", "audio", false);
    expect(reply.sound?.form).toBe("wav");
    expect(reply.note).toBe("This is system voice. Not there: piper.");
  });

  it("has its whole time, also when others were asked for before it", async () => {
    const voice = speaking(3_000);
    const replies = await Promise.all(
      ["slow 1", "slow 2", "slow 3"].map((text) => voice.reply(text, "audio", false)),
    );
    expect(replies.map(({ note }) => note)).toEqual([undefined, undefined, undefined]);
  });

  it("does not keep the host waiting when the program is deaf", async () => {
    const program = start([process.execPath, fake]);
    expect((await program.ask("say", { text: "deaf" })).form).toBe("wav");
    await program.close();
    await program.close();
  });

  it("stays text when the program is not there or was closed", async () => {
    const program = start(["/nowhere/at/all"]);
    const voice = new Voice({ program, flags: flags("speak") });
    expect(await voice.reply("Έτοιμο", "audio", false)).toEqual({
      text: "Έτοιμο",
      note: "Η φωνή δεν δουλεύει τώρα. Η απάντηση μένει κείμενο.",
    });
    await program.close();
    expect((await voice.reply("x", "audio", false)).note).toBeDefined();
  });

  it("goes to the right one when many are asked for at once", async () => {
    const voice = speaking();
    const words = Array.from({ length: 40 }, (_, index) => `λέξη ${index}`);
    const replies = await Promise.all(words.map((word) => voice.reply(word, "audio", false)));
    expect(replies.map(({ sound }) => Buffer.from(sound?.data ?? []).toString())).toEqual(words);
  });
});

describe("/voice", () => {
  it("is chosen for each chat, and says what holds when the word is wrong", () => {
    const modes = new VoiceModes();
    expect(modes.of("a")).toBe("auto");
    expect(modes.command("a", "/voice text")?.el).toBe("Απαντήσεις: πάντα κείμενο.");
    expect([modes.of("a"), modes.of("b")]).toEqual(["text", "auto"]);
    for (const wrong of ["/voice", "/voice loud", "/voice audio now"]) {
      expect(modes.command("a", wrong)?.en).toContain("Now it is: text");
    }
    expect(modes.command("a", "voice audio")).toBeNull();
    expect(modes.command("a", "/voices audio")).toBeNull();
    expect(modes.of("a")).toBe("text");
    expect([answerMode("auto", true), answerMode("auto", false)]).toEqual(["both", "text"]);
    expect([answerMode("audio", false), answerMode("text", true)]).toEqual(["audio", "text"]);
  });
});
