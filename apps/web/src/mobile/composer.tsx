/** The field of a message and its button, the same for what was typed and for what was spoken. A phone that only reads is told so instead. */
import { useId } from "react";
import { useLive } from "./context.ts";
import type { Draft } from "./draft.ts";
import { State } from "./icons.tsx";

export function Composer({
  draft,
  sessionId,
  label,
  onSent,
}: {
  readonly draft: Draft;
  readonly sessionId: string;
  readonly label: string;
  readonly onSent?: () => void;
}) {
  const { words, acts } = useLive();
  const id = useId();
  if (acts === false) return <State sign="off">{words.readerChat}</State>;
  return (
    <form
      className="card"
      onSubmit={(event) => {
        event.preventDefault();
        void draft.send(sessionId).then((isSent) => {
          if (isSent) onSent?.();
        });
      }}
    >
      <div className="field">
        <label htmlFor={id}>{label}</label>
        <textarea
          id={id}
          value={draft.text}
          placeholder={words.chatPlaceholder}
          onChange={(event) => draft.setText(event.target.value)}
          maxLength={8000}
        />
      </div>
      <button
        type="submit"
        className="primary"
        disabled={draft.isSending || draft.text.trim() === ""}
      >
        {draft.isSending ? words.sending : words.chatSend}
      </button>
      {/* It is there before its words are, or a screen reader does not say them. */}
      <div role="status" className="told">
        {draft.notice === null ? null : (
          <State sign={draft.notice === "chatSent" ? "ok" : "warn"}>{words[draft.notice]}</State>
        )}
      </div>
    </form>
  );
}
