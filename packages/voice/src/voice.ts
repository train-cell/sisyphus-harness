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

/** What was heard. The words are the ones of the speaker, as well as a program understood them. */
export interface Heard {
  readonly kind: "heard";
  readonly text: string;
  readonly language: Language;
  readonly seconds: number;
  /** Shown to the person at once, so that they see what was understood. */
  readonly echo: string;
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
  /** Why there is no sound although one was wanted. */
  readonly note?: string;
}

export interface VoiceOptions {
  readonly program: VoiceProgram;
  readonly flags: VoiceFlags;
}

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
    try {
      const data = Buffer.from(sound).toString("base64");
      const answer = await this.#program.ask("hear", { data, from_channel: fromChannel });
      const { text, language, seconds } = answer;
      if (typeof text !== "string" || !isLanguage(language) || typeof seconds !== "number") {
        throw VoiceError.failed("the answer has another form");
      }
      const echo = language === "el" ? `Άκουσα: «${text}»` : `I heard: “${text}”`;
      return { kind: "heard", text, language, seconds, echo };
    } catch (error) {
      const { code, el, en } = asVoiceError(error);
      return { kind: "write", code, reason: `${el}\n${en}` };
    }
  }

  /** The answer as text, and as sound when the chat wants it and a voice is there. */
  async reply(text: string, mode: VoiceMode, cameAsVoice: boolean): Promise<Reply> {
    if (answerMode(mode, cameAsVoice) === "text" || !this.#flags.isOn("speak")) return { text };
    try {
      const { data, form } = await this.#program.ask("say", { text });
      if (typeof data !== "string" || (form !== "ogg" && form !== "wav")) {
        throw VoiceError.failed("the answer has another form");
      }
      return { text, sound: { form, data: new Uint8Array(Buffer.from(data, "base64")) } };
    } catch (error) {
      const { el, en } = asVoiceError(error);
      return { text, note: /\p{Script=Greek}/u.test(text) ? el : en };
    }
  }

  /**
   * A program can mishear "do not delete". So a request that came as voice may only read until the person has seen the words and
   * said yes, or has written them. `toolClass` is the class of the tool that the run wants to use next.
   */
  static mustShowFirst(heard: Heard | null, isConfirmed: boolean, toolClass: ToolClass): boolean {
    return heard !== null && !isConfirmed && !ONLY_READS.has(toolClass);
  }
}

const asVoiceError = (error: unknown): VoiceError =>
  error instanceof VoiceError ? error : VoiceError.failed("an unknown fault");
