/**
 * `/speak` and its key (plan §13, H9): the first press begins to record, the next one ends it, and what the voice program of this computer has
 * understood lands in the line. The person reads it there and sends it, so nothing is begun by a voice. It is the same program, with the same switch
 * of the owner, as for the button of the page. Before the microphone opens, everything that could be missing is looked at.
 */
import { BRAND } from "@harness/protocol";
import { oneLine, visible } from "@harness/tools";
import { messageOf } from "../cause.ts";
import { type Language, languageOf } from "../history/language.ts";
import type { KernelDoor } from "../kernel.ts";
import { type Recording, record, recorderOf } from "../work/recording.ts";
import { voiceStatusOf } from "../work/voice.ts";

type Env = Readonly<Record<string, string | undefined>>;
type VoiceProgram = import("@harness/gateways").VoiceProgram;

const MOST_LETTERS = 10_000;

const WORDS = {
  en: {
    off: `speaking is off. ${BRAND.command} flags set voice.hear on turns it on, for a local program that you have set up: docs/guides/VOICE.md`,
    far: "you are here over ssh, and the microphone would be the one of the other computer. Dictate where you sit, and paste it",
    noRecorder:
      "no program here can record: ffmpeg (on Linux also arecord or parec) has to be installed by you",
    noEngine:
      "no program here understands a voice yet: name one and its model in config/voice.json (docs/guides/VOICE.md)",
    missing: (what: string) => `nothing here can understand a voice now: ${what}`,
    silence:
      "there was only silence. Is the right microphone chosen, and may this terminal use it? The settings of the system say it",
    failed: (why: string) => `the recording did not work: ${why}`,
    empty: "no words were understood. Say it once more, or write it",
    dropped: "the recording is dropped",
  },
  el: {
    off: `η ομιλία είναι κλειστή. Το ${BRAND.command} flags set voice.hear on την ανοίγει, για ένα τοπικό πρόγραμμα που έχεις στήσει: docs/guides/VOICE.md`,
    far: "είσαι εδώ μέσω ssh, και το μικρόφωνο θα ήταν του άλλου υπολογιστή. Υπαγόρευσε εκεί που κάθεσαι, και επικόλλησέ το",
    noRecorder:
      "κανένα πρόγραμμα εδώ δεν μπορεί να γράψει ήχο: το ffmpeg (σε Linux και τα arecord ή parec) το εγκαθιστάς εσύ",
    noEngine:
      "κανένα πρόγραμμα εδώ δεν καταλαβαίνει ακόμη ομιλία: γράψε ένα με το μοντέλο του στο config/voice.json (docs/guides/VOICE.md)",
    missing: (what: string) => `τίποτα εδώ δεν μπορεί να καταλάβει ομιλία τώρα: ${what}`,
    silence:
      "ακούστηκε μόνο σιωπή. Είναι το σωστό μικρόφωνο, και μπορεί αυτό το τερματικό να το χρησιμοποιεί; Το λένε οι ρυθμίσεις του συστήματος",
    failed: (why: string) => `η εγγραφή δεν έγινε: ${why}`,
    empty: "δεν κατάλαβα λέξεις. Πες το άλλη μία φορά, ή γράψε το",
    dropped: "η εγγραφή πετάχτηκε",
  },
} as const satisfies Record<Language, unknown>;

export type SpeechNow =
  | { readonly phase: "begins" }
  | { readonly phase: "listens"; readonly seconds: number; readonly isSilent: boolean }
  | { readonly phase: "understands" };

export interface SpeechAround {
  readonly env: Env;
  readonly kernel: KernelDoor;
  readonly onWords: (text: string) => void;
  readonly onSay: (text: string) => void;
  readonly onChange: () => void;
}

export class Speech {
  readonly #around: SpeechAround;
  #recording: Recording | null = null;
  #isUnderstanding = false;
  /** The one that goes on now. Another one begins only behind it. */
  #now: { readonly stop: AbortController; readonly over: Promise<void> } | null = null;

  constructor(around: SpeechAround) {
    this.#around = around;
  }

  get now(): SpeechNow | null {
    if (this.#now === null) return null;
    if (this.#isUnderstanding) return { phase: "understands" };
    // A program needs a moment before it has the microphone. What is said until then nobody hears, so it does not say yet that it listens.
    if (this.#recording === null || this.#recording.seconds === 0) return { phase: "begins" };
    const { seconds, isSilent } = this.#recording;
    return { phase: "listens", seconds, isSilent };
  }

  /** The key and `/speak`: begins, or ends what is being recorded. */
  async press(): Promise<void> {
    if (this.#now !== null) {
      if (this.now?.phase === "begins") this.drop();
      else this.#recording?.end();
      return;
    }
    const stop = new AbortController();
    const { promise: begun, resolve } = Promise.withResolvers<void>();
    const over = this.#listen(stop.signal, resolve).finally(() => {
      this.#now = null;
      this.#recording = null;
      this.#isUnderstanding = false;
      this.#around.onChange();
      resolve();
    });
    this.#now = { stop, over };
    this.#around.onChange();
    // Whoever has typed it reads next either that it listens or why it does not.
    await begun;
  }

  /** Esc. False: nothing was there to drop. */
  drop(): boolean {
    if (this.#now === null) return false;
    if (!this.#now.stop.signal.aborted) {
      this.#now.stop.abort();
      this.#recording?.drop();
      this.#around.onSay(WORDS[languageOf(this.#around.env)].dropped);
    }
    return true;
  }

  async close(): Promise<void> {
    this.#now?.stop.abort();
    this.#recording?.drop();
    await this.#now?.over;
  }

  async #listen(stop: AbortSignal, begun: () => void): Promise<void> {
    const { env, onSay, onWords, onChange } = this.#around;
    const words = WORDS[languageOf(env)];
    let program: VoiceProgram | null = null;
    const closed = () => void program?.close();
    stop.addEventListener("abort", closed, { once: true });
    try {
      const [{ Voice, VoiceProgram }, { speechSettingOf, voiceFlagsOf }] = await Promise.all([
        import("@harness/gateways"),
        import("../gateway/voice.ts"),
      ]);
      const flags = await voiceFlagsOf(await this.#around.kernel.system());
      if (!flags.isOn("hear")) return onSay(words.off);
      if (env.SSH_CONNECTION || env.SSH_TTY) return onSay(words.far);
      const recorder = recorderOf(env);
      if (recorder === null) return onSay(words.noRecorder);
      const setting = speechSettingOf(env, this.#around.kernel.appHome);
      program = new VoiceProgram({ command: setting.command, env: setting.env });
      const { hearing } = voiceStatusOf(await program.ask("status", {}));
      if (hearing.length === 0) return onSay(words.noEngine);
      if (hearing.every(({ missing }) => missing !== ""))
        return onSay(words.missing(hearing.map(({ missing }) => oneLine(missing, 200)).join("; ")));
      if (stop.aborted) return;
      this.#recording = record(recorder, env, () => {
        begun();
        onChange();
      });
      const recorded = await this.#recording.over;
      if (recorded.kind === "dropped" || stop.aborted) return;
      if (recorded.kind === "silence") return onSay(words.silence);
      if (recorded.kind === "failed") return onSay(words.failed(recorded.why));
      this.#isUnderstanding = true;
      onChange();
      // Not as from a phone, which may send a minute: whoever sits here may speak for two.
      const heard = await new Voice({ program, flags }).hear(recorded.wav, false);
      if (stop.aborted) return;
      if (heard.kind === "write") {
        const [el = "", en = el] = heard.reason.split("\n");
        return onSay(oneLine(languageOf(env) === "el" ? el : en, 300));
      }
      // In one line, and never the beginning of a command: a program can hear a sign that nobody has said.
      const text = visible(heard.text).replace(/\s+/gu, " ").trim().slice(0, MOST_LETTERS);
      const said = text.replace(/^[/!\s]+/u, "");
      if (said === "") onSay(words.empty);
      else onWords(said);
    } catch (error) {
      if (stop.aborted) return;
      const { el, en } = error as { el?: unknown; en?: unknown };
      const own = languageOf(env) === "el" ? el : en;
      onSay(
        typeof own === "string" ? oneLine(own, 300) : words.failed(oneLine(messageOf(error), 300)),
      );
    } finally {
      stop.removeEventListener("abort", closed);
      await program?.close();
    }
  }
}
