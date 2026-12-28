/**
 * A voice note becomes a request, and an answer becomes a sound (plan §13, H9). Text is always there: when anything about a voice
 * is missing or fails, the person is asked to write, or gets the answer as text.
 */
import type { ContractTypes } from "@harness/protocol";
import type { VoiceFlags } from "./flags.ts";
import { answerMode, type VoiceMode } from "./mode.ts";
import { VoiceError, type VoiceProgram } from "./program.ts";

export type Language = "el" | "en";
type ToolClass = ContractTypes["ToolClass"];
const ONLY_READS: ReadonlySet<ToolClass> = new Set(["read", "search"]);

/**
 * What was heard. The words are the ones of the speaker, as well as a program understood them. They are a request like a typed one and
 * nothing more: whoever takes them never reads them as a command like `approve`, or as the answer to a question of the kernel.
 */
export interface Heard {
  readonly kind: "heard";
  readonly text: string;
  readonly language: Language;
  readonly seconds: number;
  /** The program that listened. */
  readonly by: string;
  /** Shown to the person at once, so that they see what was understood, and which program was not there. */
  readonly echo: string;
}

/** How the person said yes to the words that they were shown. */
export interface Yes {
  readonly how: "typed" | "button" | "voice";
  /** The words that they said yes to. */
  readonly text: string;
}

/** Nothing was heard. `reason` is for the person, in both languages when nobody knows theirs. */
export interface Unheard {
  readonly kind: "write";
  readonly code: string;
  readonly reason: string;
}

export interface Spoken {
  readonly form: "ogg" | "wav";
  readonly data: Uint8Array;
}

export interface Reply {
  readonly text: string;
  readonly sound?: Spoken;
  /** Why there is no sound although one was wanted, or that it is not the voice that was wanted first. */
  readonly note?: string;
}

/** What came of a wish to hear a text. The text itself is there in both cases. */
export type Said =
  | { readonly kind: "sound"; readonly sound: Spoken; readonly note?: string }
  | { readonly kind: "text"; readonly code: string; readonly note?: string };

export interface VoiceOptions {
  readonly program: VoiceProgram;
  readonly flags: VoiceFlags;
}

/** As much as the program takes (`python/harness_voice/sound.py`). */
export const MOST_BYTES = 25 * 1024 * 1024;
const isGreek = (text: string): boolean => /\p{Script=Greek}/u.test(text);

/** The owner has named programs in an order. When the first one is not there, that is said. */
const passedOver = (answer: Record<string, unknown>, inGreek: boolean): string => {
  const { by, passed_over: names } = answer;
  if (!Array.isArray(names) || names.length === 0) return "";
  const list = names.map(String).join(", ");
  return inGreek
    ? `Από: ${String(by)}. Δεν υπάρχει: ${list}.`
    : `This is ${String(by)}. Not there: ${list}.`;
};

const isLanguage = (value: unknown): value is Language => value === "el" || value === "en";

export class Voice {
  readonly #program: VoiceProgram;
  readonly #flags: VoiceFlags;

  constructor(options: VoiceOptions) {
    this.#program = options.program;
    this.#flags = options.flags;
  }

  /** `fromChannel`: a messenger or a phone, with a limit of one minute. */
  async hear(sound: Uint8Array, fromChannel: boolean): Promise<Heard | Unheard> {
    if (!this.#flags.isOn("hear")) {
      return {
        kind: "write",
        code: "ERR_VOICE_OFF",
        reason:
          "Τα ηχητικά μηνύματα είναι κλειστά. Γράψε το μήνυμα.\nVoice notes are off. Please write the message.",
      };
    }
    if (sound.length > MOST_BYTES) {
      return {
        kind: "write",
        code: "ERR_VOICE_LONG",
        reason:
          "Το ηχητικό μήνυμα είναι πολύ μεγάλο. Στείλε ένα μικρότερο ή γράψε το μήνυμα.\nThe voice message is too long. Send a shorter one or write the message.",
      };
    }
    try {
      const data = Buffer.from(sound).toString("base64");
      const answer = await this.#program.ask("hear", { data, from_channel: fromChannel });
      const { text, language, seconds, by } = answer;
      if (
        typeof text !== "string" ||
        !isLanguage(language) ||
        typeof seconds !== "number" ||
        typeof by !== "string"
      ) {
        throw VoiceError.failed("the answer has another form");
      }
      const words = language === "el" ? `Άκουσα: «${text}»` : `I heard: “${text}”`;
      const echo = [words, passedOver(answer, language === "el")].filter(Boolean).join("\n");
      return { kind: "heard", text, language, seconds, by, echo };
    } catch (error) {
      const { code, el, en } = asVoiceError(error);
      return { kind: "write", code, reason: `${el}\n${en}` };
    }
  }

  /** The answer as text, and as sound when the chat wants it and a voice is there. */
  async reply(text: string, mode: VoiceMode, cameAsVoice: boolean): Promise<Reply> {
    if (answerMode(mode, cameAsVoice) === "text" || !this.#flags.isOn("speak")) return { text };
    const said = await this.speak(text);
    return {
      text,
      ...(said.kind === "sound" ? { sound: said.sound } : {}),
      ...(said.note === undefined ? {} : { note: said.note }),
    };
  }

  /** The sound of a text for whoever asks for it now, or the code and the words of why there is none. A page that plays no Ogg asks for `wav`. */
  async speak(text: string, wanted: Spoken["form"] = "ogg"): Promise<Said> {
    if (!this.#flags.isOn("speak")) return { kind: "text", code: "ERR_VOICE_OFF" };
    try {
      const answer = await this.#program.ask("say", {
        text,
        ...(wanted === "ogg" ? {} : { as_ogg: false }),
      });
      const { data, form } = answer;
      if (typeof data !== "string" || (form !== "ogg" && form !== "wav")) {
        throw VoiceError.failed("the answer has another form");
      }
      const note = passedOver(answer, isGreek(text));
      const sound: Spoken = { form, data: new Uint8Array(Buffer.from(data, "base64")) };
      return note === "" ? { kind: "sound", sound } : { kind: "sound", sound, note };
    } catch (error) {
      const { code, el, en } = asVoiceError(error);
      // Nobody has to write anything here: the answer is there as text.
      const { el: greek, en: english } = code === "ERR_VOICE_FAILED" ? STAYS : { el, en };
      return { kind: "text", code, note: isGreek(text) ? greek : english };
    }
  }

  /**
   * A program can mishear "do not delete". So a request that came as voice may only read until the person has seen the words and
   * said yes to these very words, with a key or a button: a spoken yes can be misheard too. `toolClass` is the class of the tool that
   * the run wants to use next.
   */
  static mustShowFirst(heard: Heard | null, yes: Yes | null, toolClass: ToolClass): boolean {
    if (heard === null || ONLY_READS.has(toolClass)) return false;
    return yes === null || yes.how === "voice" || yes.text !== heard.text;
  }
}

const STAYS = {
  el: "Η φωνή δεν δουλεύει τώρα. Η απάντηση μένει κείμενο.",
  en: "The voice does not work now. The answer stays text.",
};

const asVoiceError = (error: unknown): VoiceError =>
  error instanceof VoiceError ? error : VoiceError.failed("an unknown fault");
