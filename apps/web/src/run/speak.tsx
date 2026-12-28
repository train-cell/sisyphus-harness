/** The button beside an answer of the Studio that reads it aloud, and what stands in its place when there is no sound. */
import type { Spoken } from "@harness/bff/wire";
import { change, newCommand } from "../api/client.ts";
import { Button } from "../ui/parts.tsx";
import { useWords } from "../words/index.ts";
import { type AskSound, beginningOf, SPEAK_MS, useSpeaking } from "./speaking.ts";

export const askSound: AskSound = (text, form, signal) =>
  change<Spoken>(
    "POST",
    "/voice/speak",
    { command_id: newCommand(), text, form },
    { signal, within: SPEAK_MS },
  );

export function Speak({ text, label }: { text: string; label?: string }) {
  const { speak: words } = useWords();
  const { now, press } = useSpeaking(askSound);
  const { text: spoken, isWhole } = beginningOf(text);
  const isOn = now.at === "asking" || now.at === "speaking";
  if (spoken === "") return null;
  return (
    <>
      <Button isSmall look="quiet" sign="sound" onClick={() => press(spoken)}>
        {isOn ? words.stop : (label ?? words.read)}
      </Button>
      <span role="status" className="text-sm text-secondary empty:hidden">
        {now.at === "asking"
          ? words.waits
          : now.at === "failed"
            ? (words.failed[now.code] ?? words.failed.otherwise)
            : now.at === "speaking" && !isWhole
              ? words.beginning
              : ""}
      </span>
    </>
  );
}
