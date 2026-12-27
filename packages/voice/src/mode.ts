/** `/voice auto|text|audio`: how the answers of a chat come back (H15). */

export type VoiceMode = "auto" | "text" | "audio";

const MODES: readonly VoiceMode[] = ["auto", "text", "audio"];
const isMode = (word: string): word is VoiceMode => (MODES as readonly string[]).includes(word);

/**
 * What one answer part is sent as: `text`, `audio` (its sound, and its text only when no sound can be sent) or `both` (the sound of its
 * summary, then the text in full). With `auto` a written message gets text, and a voice note gets both.
 */
export type Answer = "text" | "audio" | "both";

export function answerMode(mode: VoiceMode, cameAsVoice: boolean): Answer {
  if (mode === "auto") return cameAsVoice ? "both" : "text";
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
    const el = {
      auto: "κείμενο για γραπτό μήνυμα, ήχος και κείμενο για ηχητικό",
      text: "πάντα κείμενο",
      audio: "πάντα ήχος, και κείμενο μόνο όταν δεν μπορεί να σταλεί ήχος",
    }[word];
    const en = {
      auto: "text for a written message, sound and text for a voice note",
      text: "always text",
      audio: "always sound, and text only when no sound can be sent",
    }[word];
    return { el: `Απαντήσεις: ${el}.`, en: `Answers: ${en}.` };
  }
}
