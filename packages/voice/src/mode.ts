/** `/voice auto|text|audio`: how the answers of a chat come back (H15). */

export type VoiceMode = "auto" | "text" | "audio";

const MODES: readonly VoiceMode[] = ["auto", "text", "audio"];
const isMode = (word: string): word is VoiceMode => (MODES as readonly string[]).includes(word);

/** With `auto` a voice note gets a voice, and a written message gets text. */
export function answerMode(mode: VoiceMode, cameAsVoice: boolean): "text" | "audio" {
  if (mode === "auto") return cameAsVoice ? "audio" : "text";
  return mode;
}

/** What each chat has chosen. The choice of one chat says nothing about another one. */
export class VoiceModes {
  readonly #chosen = new Map<string, VoiceMode>();

  of(chat: string): VoiceMode {
    return this.#chosen.get(chat) ?? "auto";
  }

  /** Reads the command. Null when the text is another one, else the answer for the person in both languages. */
  command(chat: string, text: string): { readonly el: string; readonly en: string } | null {
    const [name, word, ...rest] = text.trim().split(/\s+/u);
    if (name !== "/voice") return null;
    if (word === undefined || rest.length > 0 || !isMode(word)) {
      const now = this.of(chat);
      return {
        el: `Τώρα ισχύει: ${now}. Γράψε /voice auto, /voice text ή /voice audio.`,
        en: `Now it is: ${now}. Write /voice auto, /voice text or /voice audio.`,
      };
    }
    this.#chosen.set(chat, word);
    const el = { auto: "όπως μου μιλάς", text: "πάντα κείμενο", audio: "πάντα και ήχος" }[word];
    const en = { auto: "the way you write to me", text: "always text", audio: "always with sound" }[
      word
    ];
    return { el: `Απαντήσεις: ${el}.`, en: `Answers: ${en}.` };
  }
}
