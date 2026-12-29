/**
 * The voice notes of WhatsApp (plan §13, function 2, H15; R2, R37). The audio of a voice note is kept as a file in the temporary folder of
 * the plugin only for its turn. The file goes when the turn ends, also when the speech program fails. A process that is killed in the middle
 * of a turn cannot remove it, so the next start of the channel removes everything that is left in that folder.
 */
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { VoiceFlags, VoiceProgram } from "@harness/voice";
import { ensurePluginFolder } from "./paths.ts";

/** What the channel needs to hear a voice note: the speech program, the owner's switches, and the bytes of a note from the phone. */
export interface VoiceWiring {
  readonly program: VoiceProgram;
  /** Asked for each note and each answer, so a switch that the owner turns off counts at once. */
  readonly flags: () => Promise<VoiceFlags>;
  /**
   * The bytes of a voice note, by its reference. The real socket gets them from the WhatsApp library (pending-live: the library is not
   * installed); a mock build gets them from the test.
   */
  readonly fetchSound: (mediaRef: string) => Promise<Uint8Array>;
}

/** The mimetype that WhatsApp takes for a sound of the given form: an opus voice note in an ogg file, or a wav file. */
export function mimetypeOf(form: "ogg" | "wav"): string {
  return form === "ogg" ? "audio/ogg; codecs=opus" : "audio/wav";
}

/** The name of the audio of one turn. */
const TURN_FILE = /^[0-9a-f]{32}\.audio$/;

/** The temporary folder of the plugin for the audio of the turns that are running. */
export class SoundCache {
  readonly #folder: string;

  private constructor(folder: string) {
    this.#folder = folder;
  }

  /** Opens the folder and removes the audio that an earlier process left in it. Anything else there is not ours, and stays. */
  static open(appHome: string): SoundCache {
    const folder = join(ensurePluginFolder(appHome), "tmp");
    for (const entry of readdirSync(folder, { withFileTypes: true }))
      if (entry.isFile() && TURN_FILE.test(entry.name))
        rmSync(join(folder, entry.name), { force: true });
    return new SoundCache(folder);
  }

  /**
   * Keeps the sound as a file for one turn, and gives the turn its bytes back from that file. The file is removed when the turn ends, also
   * when `run` throws. The name is random, so two turns never share a file.
   */
  async turn<T>(sound: Uint8Array, run: (sound: Uint8Array) => Promise<T>): Promise<T> {
    const path = join(this.#folder, `${randomBytes(16).toString("hex")}.audio`);
    writeFileSync(path, sound, { mode: 0o600, flag: "wx" });
    try {
      return await run(readFileSync(path));
    } finally {
      rmSync(path, { force: true });
    }
  }
}
