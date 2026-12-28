/** The field of a message and its button, the same for what was typed and for what was spoken. A phone that only reads is told so instead. */
import { useId, useRef } from "react";
import { useIncoming } from "../run/putting.ts";
import { useLive } from "./context.ts";
import type { Draft } from "./draft.ts";
import { State } from "./icons.tsx";
import { ChoosePicture, PicturesOf } from "./pictures.tsx";

const SENT: ReadonlySet<Draft["notice"]> = new Set(["chatSent", "chatSteered"]);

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
  const field = useRef<HTMLTextAreaElement>(null);
  const { pictures } = draft;
  const { onPaste, isOver, drop } = useIncoming(pictures.add);
  const isEmpty = draft.text.trim() === "" && pictures.all.length === 0;
  if (acts === false) return <State sign="off">{words.readerChat}</State>;
  return (
    <form
      className={isOver ? "card is-over" : "card"}
      {...drop}
      onSubmit={(event) => {
        event.preventDefault();
        void draft.send(sessionId).then((isSent) => {
          if (isSent) onSent?.();
        });
      }}
    >
      <div className="field with-choice">
        <label htmlFor={id}>{label}</label>
        <textarea
          ref={field}
          id={id}
          onPaste={onPaste}
          value={draft.text}
          placeholder={words.chatPlaceholder}
          onChange={(event) => draft.setText(event.target.value)}
          maxLength={8000}
        />
        <ChoosePicture pictures={pictures} />
      </div>
      <PicturesOf pictures={pictures} onTaken={() => field.current?.focus()} />
      <button
        type="submit"
        className="primary"
        disabled={draft.isSending || pictures.isMaking || isEmpty}
      >
        {draft.isSending ? words.sending : words.chatSend}
      </button>
      {/* It is there before its words are, or a screen reader does not say them. */}
      <div role="status" className="told">
        {draft.notice === null ? null : (
          <State sign={SENT.has(draft.notice) ? "ok" : "warn"}>{words[draft.notice]}</State>
        )}
      </div>
    </form>
  );
}
