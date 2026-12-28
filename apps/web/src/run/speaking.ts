/**
 * An answer read aloud (plan H15 "a text answer with optional speech"): the computer of the owner makes the sound, and this page plays it. It
 * happens only after a press, and one answer speaks at a time. The Studio and the phone both use this, each with its own way to the server.
 */
import { MOST_SPOKEN_LETTERS, type Spoken } from "@harness/bff/wire";
import { useCallback, useEffect, useRef, useState } from "react";

/** The whole time that the voice program may take for the longest text. */
export const SPEAK_MS = 420_000;
type Form = "ogg" | "wav";
export type AskSound = (text: string, form: Form, signal: AbortSignal) => Promise<Spoken>;

export type Speaking =
  | { readonly at: "silent" | "asking" | "speaking" }
  /** There is no sound. The page has its own words for the code. */
  | { readonly at: "failed"; readonly code: string };

const SILENT: Speaking = { at: "silent" };
/** The answer that speaks now, on this page. The next press ends it, wherever it stands. */
let endOther: (() => void) | null = null;

/** The beginning of a long text, up to the end of a sentence or at least of a word: as much as is spoken at once. */
export function beginningOf(text: string): { readonly text: string; readonly isWhole: boolean } {
  const letters = [...text.trim()];
  if (letters.length <= MOST_SPOKEN_LETTERS) return { text: letters.join(""), isWhole: true };
  const part = letters.slice(0, MOST_SPOKEN_LETTERS).join("");
  const sentence = Math.max(...[". ", "; ", "! ", "? ", "\n"].map((end) => part.lastIndexOf(end)));
  const cut = sentence > part.length / 2 ? sentence + 1 : part.lastIndexOf(" ");
  return { text: (cut > 0 ? part.slice(0, cut) : part).trim(), isWhole: false };
}

const bytesOf = (base64: string): ArrayBuffer =>
  Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0)).buffer;

export function useSpeaking(ask: AskSound): {
  readonly now: Speaking;
  /** Begins to read `text` aloud, or ends what speaks. */
  readonly press: (text: string) => void;
} {
  const [now, setNow] = useState<Speaking>(SILENT);
  const end = useRef<(() => void) | null>(null);
  const asked = useRef(ask);
  asked.current = ask;

  const press = useCallback((text: string) => {
    if (end.current !== null) {
      end.current();
      return;
    }
    endOther?.();
    const stopped = new AbortController();
    // A browser gives sound only to what a press has opened, so it is opened here and not when the sound has come.
    const player = new AudioContext();
    const over = (next: Speaking): void => {
      if (end.current !== stop) return;
      end.current = null;
      if (endOther === stop) endOther = null;
      stopped.abort();
      // intentionally ignored: a player that is closed already is what is wanted
      player.close().catch(() => undefined);
      setNow(next);
    };
    const stop = (): void => over(SILENT);
    [end.current, endOther] = [stop, stop];
    setNow({ at: "asking" });
    void (async () => {
      try {
        for (const form of ["ogg", "wav"] as const) {
          const said = await asked.current(text, form, stopped.signal);
          if (stopped.signal.aborted) return;
          if (said.kind === "text") return over({ at: "failed", code: said.code });
          // intentionally ignored: not every browser reads Ogg, and it then asks for the form that all of them read
          const sound = await player.decodeAudioData(bytesOf(said.data)).catch(() => null);
          if (stopped.signal.aborted) return;
          if (sound === null) continue;
          const source = player.createBufferSource();
          source.buffer = sound;
          source.connect(player.destination);
          source.onended = stop;
          source.start();
          setNow({ at: "speaking" });
          return;
        }
        over({ at: "failed", code: "ERR_NO_PLAYER" });
      } catch (error) {
        const { code } = (error ?? {}) as { code?: unknown };
        over({ at: "failed", code: typeof code === "string" ? code : "ERR_VOICE_FAILED" });
      }
    })();
  }, []);

  useEffect(() => () => end.current?.(), []);
  return { now, press };
}
