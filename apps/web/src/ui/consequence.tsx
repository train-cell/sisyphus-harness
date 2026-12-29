/**
 * A button for something that has a consequence (plan H13 "Review flow"): it says exactly what happens, asks once, takes no second press
 * before the server has answered, and says how it went. Nothing is shown as done before the server has said so.
 */
import { type ReactNode, useState } from "react";
import type { Change, Sent } from "../api/change.ts";
import { isSignedOut } from "../api/client.ts";
import { useWords } from "../words/index.ts";
import { Dialog } from "./dialog.tsx";
import type { Sign } from "./icons.tsx";
import { Button, Notice, State, Wrong } from "./parts.tsx";

/** How a change went. Uncertain is a state of its own: the page never guesses. */
export function Outcome<T>({
  state,
  done,
}: {
  state: Sent<T>;
  /** What to say when it was done. A string is said, an element is shown. */
  done?: ReactNode;
}) {
  const words = useWords();
  if (state.at === "uncertain")
    return (
      <Notice role="alert" tone="warn" sign="ask" title={words.sent.uncertain}>
        <p>{words.sent.onceMore}</p>
      </Notice>
    );
  if (state.at === "refused" && !isSignedOut(state.error))
    return <Wrong error={state.error} title={words.sent.refused} />;
  return (
    <div role="status" className="empty:hidden">
      {state.at === "done" && done !== undefined && (
        <State sign="check" tone="good">
          {done}
        </State>
      )}
    </div>
  );
}

export function ConsequenceButton<Body extends object, T>({
  change,
  body,
  look = "usual",
  sign,
  isSmall = false,
  title,
  about,
  yes,
  done,
  said,
  mayOpen,
  onOpen,
  onClose,
  children,
}: {
  change: Change<Body, T>;
  body: Body;
  look?: "main" | "usual" | "danger" | "quiet";
  sign?: Sign;
  isSmall?: boolean;
  /** The consequence as a question: "Archive this skill?" */
  title: string;
  about: ReactNode;
  /** The act in the button, never only "yes". */
  yes: string;
  done?: ReactNode;
  /** For a page that says itself how it went, in the place of the usual words. */
  said?: ReactNode;
  /** For a form: whether what stands in it can be asked about at all. The form says beside its fields what is wrong. */
  mayOpen?: () => boolean;
  /** For a question about something that can change meanwhile: what the person sees now is what the answer is about. */
  onOpen?: () => void;
  onClose?: () => void;
  children: ReactNode;
}) {
  const words = useWords();
  const [isOpen, setOpen] = useState(false);
  const { state, send, reset } = change;
  const isBusy = state.at === "sending";
  return (
    <>
      <Button
        look={look}
        isSmall={isSmall}
        {...(sign === undefined ? {} : { sign })}
        onClick={() => {
          reset();
          if (mayOpen?.() === false) return;
          onOpen?.();
          setOpen(true);
        }}
      >
        {children}
      </Button>
      <Dialog
        isOpen={isOpen}
        title={title}
        // While the answer is on its way the window can be closed. What was sent is sent, and the page shows how it went.
        onClose={() => {
          setOpen(false);
          onClose?.();
        }}
      >
        <div className="space-y-3 text-secondary">{about}</div>
        <Outcome state={state} />
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => setOpen(false)}>{words.sent.no}</Button>
          <Button
            look={look === "danger" ? "danger" : "main"}
            isBusy={isBusy}
            onClick={() => void send(body).then((isDone) => isDone && setOpen(false))}
          >
            {isBusy ? words.sent.sending : yes}
          </Button>
        </div>
      </Dialog>
      {!isOpen && (said ?? <Outcome state={state} {...(done === undefined ? {} : { done })} />)}
    </>
  );
}
