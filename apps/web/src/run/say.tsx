/** The line in which a person speaks to a run: into the one that works, or as the beginning of the next one in the same session. */
import type { Begun } from "@harness/bff/wire";
import { aboutAnswer } from "@harness/cli/reply";
import { type FormEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { useChange } from "../api/change.ts";
import { LONG_MS } from "../api/client.ts";
import { useSigned } from "../api/session.ts";
import { Outcome } from "../ui/consequence.tsx";
import { useDraft } from "../ui/draft.ts";
import { Button, CommandLine } from "../ui/parts.tsx";
import { useWords } from "../words/index.ts";
import { ChoosePicture, PicturesOf, useStudioPictures } from "./pictures.tsx";
import { useIncoming } from "./putting.ts";
import { About, useReply } from "./replying.tsx";

interface Message {
  readonly text: string;
  readonly pictures?: readonly string[];
}

interface SayProps {
  readonly sessionId: string;
  /** It still reads what a person sends. */
  readonly isAtWork: boolean;
  /** The run whose program is gone: nobody reads before somebody goes on with it. Null while a program works on it, or when it has ended. */
  readonly goneRun: string | null;
  readonly onBegun: (runId: string) => void;
  /** In a pane there is little room, so the name stands inside of the field, and only a screen reader hears the hint of a run that has its program. */
  readonly isShort?: boolean;
}

export function Say({ sessionId, isAtWork, goneRun, onBegun, isShort = false }: SayProps) {
  const { say: words } = useWords();
  const { command } = useSigned();
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const { text, write, sent } = useDraft(`say ${sessionId}`);
  const [isEmpty, setEmpty] = useState(false);
  const { answer, drop: forget } = useReply(sessionId);
  /** Which one it was about at the last look. A page that opens with one does not take the place of the reader away. */
  const before = useRef(answer);
  useEffect(() => {
    if (answer !== null && answer !== before.current) field.current?.focus();
    before.current = answer;
  }, [answer]);
  /** Where the last words went. The run can end in the meantime, and their answer still belongs to their way. */
  const [way, setWay] = useState<"steer" | "message">("steer");
  const pictures = useStudioPictures(`say ${sessionId}`, sessionId);
  const { isOver, onPaste, drop } = useIncoming(pictures.add);
  const at = `/sessions/${encodeURIComponent(sessionId)}`;
  const steer = useChange<Message>({
    ...{ method: "POST", path: `${at}/steer`, touches: ["/runs"] },
  });
  const message = useChange<Message, Begun>({
    ...{ method: "POST", path: `${at}/messages`, touches: ["/runs"], within: LONG_MS },
    onDone: ({ run_id }) => onBegun(run_id),
  });
  const { state } = way === "steer" ? steer : message;
  const isSending = state.at === "sending";
  const isBusy = isSending || pictures.isMaking;
  const name = isAtWork ? words.toRun : words.toSession;
  const hint = goneRun !== null ? words.waits : isAtWork ? words.steers : words.begins;
  const done = goneRun !== null ? words.kept : words.steered;

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    if (isBusy) return;
    const { ids } = pictures;
    if (text.trim() === "" && ids.length === 0) {
      setEmpty(true);
      field.current?.focus();
      return;
    }
    setWay(isAtWork ? "steer" : "message");
    const words = answer === null ? text : aboutAnswer(text, answer, null);
    const wish = {
      text: words.trim() === "" ? "" : words,
      ...(ids.length > 0 && { pictures: ids }),
    };
    if (!(await (isAtWork ? steer : message).send(wish))) return;
    sent(text);
    pictures.take(ids);
    forget();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    void send();
  };

  return (
    <form
      noValidate
      onSubmit={(event) => void send(event)}
      {...drop}
      className={`space-y-1.5 border-t py-3 ${isOver ? "border-amber bg-amber-soft" : "border-subtle"}`}
    >
      <label htmlFor={id} className={isShort ? "sr-only" : "block text-sm font-medium"}>
        {name}
      </label>
      {answer !== null && (
        <About
          id={`${id}-about`}
          answer={answer}
          onDrop={() => {
            forget();
            field.current?.focus();
          }}
        />
      )}
      <div className="flex flex-wrap items-end gap-2">
        <textarea
          ref={field}
          id={id}
          rows={isShort ? 1 : 2}
          placeholder={isShort ? name : undefined}
          value={text}
          onChange={(event) => {
            write(event.target.value);
            setEmpty(false);
            if (state.at === "done") (way === "steer" ? steer : message).reset();
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          aria-invalid={isEmpty}
          aria-describedby={`${answer === null ? "" : `${id}-about `}${id}-hint ${id}-problem`}
          className="block min-w-0 flex-1 basis-40 rounded-md border border-control bg-surface px-3 py-2"
        />
        <ChoosePicture isShort pictures={pictures} />
        <Button type="submit" isBusy={isBusy}>
          {isSending ? words.sending : words.send}
        </Button>
      </div>
      <PicturesOf pictures={pictures} onTaken={() => field.current?.focus()} />
      <p
        id={`${id}-hint`}
        className={isShort && goneRun === null ? "sr-only" : "text-sm text-muted"}
      >
        {hint}
      </p>
      {goneRun !== null && <CommandLine>{`${command} resume ${goneRun}`}</CommandLine>}
      <p id={`${id}-problem`} role="alert" className="text-fail empty:hidden">
        {isEmpty ? words.empty : ""}
      </p>
      {/* A run that has ended reads nothing any more. Words that it left stand beside this (`unread.tsx`). */}
      <Outcome state={state} done={way === "steer" && isAtWork ? done : undefined} />
    </form>
  );
}
