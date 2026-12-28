/** The button under an answer that reads it aloud on the phone. The computer makes the sound; without one the words say why. */
import type { Spoken } from "@harness/bff/wire";
import { type AskSound, beginningOf, SPEAK_MS, useSpeaking } from "../run/speaking.ts";
import { call, isWithdrawn, newCommand } from "./api.ts";
import { useLive } from "./context.ts";
import { Icon } from "./icons.tsx";
import type { Words } from "./words.ts";

/** The codes for which the page has words of its own. Every other one says that the voice does not work now. */
const CODES: Readonly<Record<string, "speakOff" | "speakNone" | "speakBusy">> = {
  ERR_VOICE_OFF: "speakOff",
  ERR_SPEECH_NONE: "speakNone",
  ERR_TOO_MANY: "speakBusy",
};

export function Speak({ text }: { readonly text: string }) {
  const { words, withdrawn } = useLive();
  const ask: AskSound = async (what, form, signal) => {
    try {
      const wish = { command_id: newCommand(), text: what, form };
      return await call<Spoken>("POST", "/voice/speak", wish, signal, SPEAK_MS);
    } catch (error) {
      if (isWithdrawn(error)) withdrawn("signedOut");
      throw error;
    }
  };
  const { now, press } = useSpeaking(ask);
  const { text: spoken, isWhole } = beginningOf(text);
  if (spoken === "") return null;
  const isOn = now.at === "asking" || now.at === "speaking";
  return (
    <>
      <button type="button" onClick={() => press(spoken)}>
        <Icon sign="sound" /> {isOn ? words.speakStop : words.speakRead}
      </button>
      <p role="status" className="help">
        {toldOf(words, now.at === "failed" ? now.code : now.at, isWhole)}
      </p>
    </>
  );
}

function toldOf(words: Words, now: string, isWhole: boolean): string {
  if (now === "silent") return "";
  if (now === "asking") return words.speakWaits;
  if (now === "speaking") return isWhole ? "" : words.speakBeginning;
  return words[CODES[now] ?? "speakFailed"];
}
