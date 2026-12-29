/** Voice is an extra (plan §13). Both parts are off until the owner turns them on; without them everything is text. */
import type { ContractTypes } from "@harness/protocol";

type FeatureFlag = ContractTypes["FeatureFlag"];

export const VOICE_FLAGS = {
  hear: {
    flag_id: "voice.hear",
    what: "Turns a voice note into a request, and a sound file into words for `read`, with a local program",
  },
  speak: { flag_id: "voice.speak", what: "Also gives an answer as sound, with a local voice" },
} as const satisfies Record<string, { readonly flag_id: string; readonly what: string }>;

export type VoiceFlag = keyof typeof VOICE_FLAGS;

export class VoiceFlags {
  readonly #on: ReadonlySet<string>;

  /** A voice belongs to no model, so only the rows for every model count. */
  constructor(rows: readonly FeatureFlag[]) {
    const mine = rows.filter((row) => row.model_id === "*" && row.value.kind === "switch");
    this.#on = new Set(mine.filter((row) => row.value.value === true).map((row) => row.flag_id));
  }

  static allOff(): VoiceFlags {
    return new VoiceFlags([]);
  }

  isOn(name: VoiceFlag): boolean {
    return this.#on.has(VOICE_FLAGS[name].flag_id);
  }
}
