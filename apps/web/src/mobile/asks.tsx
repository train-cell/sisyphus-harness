/** A question of the model on the phone (plan §7.6). A phone that may act answers with a press, and the choice goes to the run as a message. */
import { useRef, useState } from "react";
import type { Item } from "../run/timeline.ts";
import { exposed } from "../ui/text.ts";
import { call, didNothing, isWithdrawn, newCommand } from "./api.ts";
import { useLive } from "./context.ts";
import { State } from "./icons.tsx";

type Asks = Extract<Item, { kind: "asks" }>;
type Told = "askSent" | "askUnknown" | "askRefused";

export function AskTurn({ item, sessionId }: { readonly item: Asks; readonly sessionId: string }) {
  const { words, acts, withdrawn } = useLive();
  const [told, setTold] = useState<Told | null>(null);
  const [isSending, setSending] = useState(false);
  /** The same answer keeps its command, so a second press after a lost line counts once. */
  const command = useRef({ text: "", id: "" });

  async function answer(text: string): Promise<void> {
    if (command.current.text !== text) command.current = { text, id: newCommand() };
    setSending(true);
    setTold(null);
    try {
      const body = { command_id: command.current.id, text };
      await call("POST", `/sessions/${encodeURIComponent(sessionId)}/steer`, body);
      setTold("askSent");
    } catch (failure) {
      if (isWithdrawn(failure)) withdrawn("signedOut");
      else if (didNothing(failure)) {
        command.current = { text: "", id: "" };
        setTold("askRefused");
      } else setTold("askUnknown");
    } finally {
      setSending(false);
    }
  }

  const isDone = isSending || told === "askSent";
  return (
    <li className="turn">
      <p className="label">{words.modelAsks}</p>
      <p className="said">{exposed(item.question)}</p>
      {item.isOpen && acts === true ? (
        <fieldset disabled={isDone}>
          <legend className="sr-only">{words.askChoices}</legend>
          {item.choices.map((choice) => (
            <button type="button" key={choice} onClick={() => void answer(choice)}>
              {exposed(choice)}
            </button>
          ))}
          <button type="button" onClick={() => void answer(words.askNoneSaid)}>
            {words.askNone}
          </button>
        </fieldset>
      ) : (
        <ol>
          {item.choices.map((choice) => (
            <li key={choice}>{exposed(choice)}</li>
          ))}
        </ol>
      )}
      {item.isOpen && acts === false ? <p className="help">{words.askReader}</p> : null}
      <div role="status" className="told">
        {told === null ? null : (
          <State sign={told === "askSent" ? "ok" : "warn"}>{words[told]}</State>
        )}
      </div>
    </li>
  );
}
