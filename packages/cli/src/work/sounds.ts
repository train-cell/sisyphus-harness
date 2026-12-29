/** Who hears a sound file for `read`: the voice program of the person, when they have switched it on (`voice.hear`). Nothing leaves this computer. */
import type { VoiceProgram } from "@harness/gateways";
import type { ContractTypes } from "@harness/protocol";
import { type SoundReader, ToolError, withDocumentCache } from "@harness/tools";
import { messageOf } from "../cause.ts";
import { EVERY_MODEL, isOn } from "./flags.ts";

type Env = Readonly<Record<string, string | undefined>>;

const FLAG = "voice.hear";
/** Where a sentence ends. The program gives one long line, and a page of `read` has lines. */
const SENTENCE = /(?<=[.!?;…])\s+/u;
/** What the program says is for somebody who has spoken a message and can write it. Here there is a file. */
const WHY: Readonly<Record<string, string>> = {
  ERR_VOICE_NONE:
    "a program for speech recognition, or ffmpeg, is missing on this computer (docs/guides/VOICE.md)",
  ERR_VOICE_FILE: "this sound file cannot be read: it is damaged, or it has another form",
  ERR_VOICE_LONG: "this sound file is too long: ten minutes at most",
  ERR_VOICE_SILENT: "no words were heard in this sound file",
  ERR_VOICE_OPEN:
    "this computer cannot keep a speech program away from the network, so none started",
  ERR_VOICE_MODEL: "the speech model is not the one that config/voice.json names, so none was used",
  ERR_VOICE_SETTINGS:
    "the file config/voice.json of the app is not right, so no program was asked (docs/guides/VOICE.md)",
  ERR_VOICE_KEPT: "the sound could not be removed: it is still in plugins/voice/tmp of the app",
};
const FAILED = "the speech recognition failed";

export interface Sounds {
  readonly read: SoundReader;
  close(): Promise<void>;
}

/** Null while the switch is off: a sound is then a file that is no text, as every other one, and no model hears of this. */
export function soundsOf(
  appHome: string,
  env: Env,
  rows: readonly ContractTypes["FeatureFlag"][],
): Sounds | null {
  if (!isOn(FLAG, EVERY_MODEL, rows)) return null;
  /** The program and its model take memory, so they start with the first sound and stay for the run. */
  let program: Promise<VoiceProgram> | null = null;
  const close = async () => {
    const opened = program;
    program = null;
    // intentionally ignored: whoever asked for the program has got its error
    await (await opened?.catch(() => null))?.close();
  };
  const hear: SoundReader = async (bytes, signal) => {
    // The program does one thing after the other and hears of no stop, so it ends with whoever asked.
    const stop = () => void close();
    signal.addEventListener("abort", stop, { once: true });
    try {
      const { Voice, VoiceFlags } = await import("@harness/gateways");
      program ??= open(appHome, env);
      const voice = new Voice({ program: await program, flags: new VoiceFlags([...rows]) });
      signal.throwIfAborted();
      const heard = await voice.hear(bytes, false);
      signal.throwIfAborted();
      if (heard.kind === "write")
        throw new ToolError(heard.code, WHY[heard.code] ?? FAILED, "none");
      const notes = [`${lengthOf(heard.seconds)}, heard by ${heard.by}`];
      return { text: heard.text.split(SENTENCE).join("\n"), notes };
    } finally {
      signal.removeEventListener("abort", stop);
    }
  };
  return { read: withDocumentCache(hear), close };
}

async function open(appHome: string, env: Env): Promise<VoiceProgram> {
  const [gateways, { speechSettingOf }] = await Promise.all([
    import("@harness/gateways"),
    import("../gateway/voice.ts"),
  ]);
  try {
    return new gateways.VoiceProgram(speechSettingOf(env, appHome));
  } catch (error) {
    throw new ToolError("ERR_VOICE_NONE", messageOf(error), "none");
  }
}

const lengthOf = (seconds: number): string => {
  const whole = Math.max(1, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  return minutes === 0 ? `${whole} s` : `${minutes} min ${whole % 60} s`;
};
