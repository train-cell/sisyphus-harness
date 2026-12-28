/**
 * The name of a conversation, and the place where the person gives it one (`sessions name` in the terminal). A name helps the person to find
 * it again. No model ever reads it.
 */
import type { NamedSession } from "@harness/bff/wire";
import { type FormEvent, useState } from "react";
import { useChange } from "../api/change.ts";
import { ApiFailed } from "../api/client.ts";
import { useRead } from "../api/read.ts";
import { Dialog } from "../ui/dialog.tsx";
import { TextField } from "../ui/fields.tsx";
import { Button, Notice, Wrong } from "../ui/parts.tsx";
import { oneLine } from "../ui/text.ts";
import { useWords } from "../words/index.ts";

/** The server takes no longer one. */
const MOST_LETTERS = 60;

const pathOf = (sessionId: string) => `/sessions/${encodeURIComponent(sessionId)}`;

export function Conversation({ sessionId }: { sessionId: string }) {
  const { naming: words } = useWords();
  const found = useRead<NamedSession>(pathOf(sessionId));
  const [isOpen, setOpen] = useState(false);
  // Without the record of the conversation nobody can say whether it has a name, so nothing is said.
  if (found.data === undefined) return null;
  const { name } = found.data;
  const [seen, heard] = name === null ? words.give : words.change;
  return (
    <span className="inline-flex max-w-full flex-wrap items-baseline gap-x-2">
      <span className={`min-w-0 wrap-anywhere ${name === null ? "text-muted" : ""}`}>
        {name === null ? words.none : oneLine(name, MOST_LETTERS)}
      </span>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="min-h-6 text-start underline underline-offset-4 hover:text-amber"
      >
        {seen} <span className="sr-only">{heard}</span>
      </button>
      <Dialog isOpen={isOpen} onClose={() => setOpen(false)} title={words.title}>
        <Form sessionId={sessionId} name={name} onOver={() => setOpen(false)} />
      </Dialog>
    </span>
  );
}

function Form({
  sessionId,
  name,
  onOver,
}: {
  sessionId: string;
  name: string | null;
  onOver: () => void;
}) {
  const { naming: words, sent } = useWords();
  const [typed, setTyped] = useState(name ?? "");
  const [isEmpty, setEmpty] = useState(false);
  const { state, send } = useChange<{ name: string }>({
    method: "PUT",
    path: `${pathOf(sessionId)}/name`,
    touches: ["/sessions", "/runs"],
  });
  const isSending = state.at === "sending";
  const isRefused =
    state.at === "refused" &&
    state.error instanceof ApiFailed &&
    state.error.code === "ERR_INVALID_REQUEST";

  const keep = async (next: string) => {
    if (await send({ name: next })) onOver();
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const next = typed.replace(/\s+/gu, " ").trim();
    // The server takes an empty name for "none", and here nobody has said that.
    if (next === "") setEmpty(true);
    else void keep(next);
  };
  return (
    <form noValidate onSubmit={submit} className="space-y-4">
      <TextField
        label={words.name}
        hint={words.hint}
        problem={isEmpty ? words.empty : isRefused ? words.refused : null}
        most={MOST_LETTERS}
        value={typed}
        onChange={(next) => {
          setTyped(next);
          setEmpty(false);
        }}
      />
      {state.at === "uncertain" && (
        <Notice role="alert" tone="warn" sign="warn" title={sent.uncertain}>
          <p>{sent.onceMore}</p>
        </Notice>
      )}
      {state.at === "refused" && !isRefused && <Wrong error={state.error} title={sent.refused} />}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" look="main" isBusy={isSending}>
          {isSending ? sent.sending : words.keep}
        </Button>
        {name !== null && (
          <Button isBusy={isSending} onClick={() => void keep("")}>
            {words.take}
          </Button>
        )}
        <Button onClick={onOver}>{sent.no}</Button>
      </div>
    </form>
  );
}
