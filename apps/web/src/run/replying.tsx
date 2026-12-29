/** An answer to one answer of before: the button beside it, and what stands above the message field until the message is sent. */
import { beginningOf } from "@harness/cli/reply";
import { createContext, useContext } from "react";
import { create } from "zustand";
import { endsWithSession } from "../ui/begun.ts";
import { Button } from "../ui/parts.tsx";
import { useWords } from "../words/index.ts";

interface Meant {
  /** The words of the model that the next message of a conversation is about. */
  readonly of: Readonly<Record<string, string>>;
  readonly choose: (sessionId: string, answer: string | null) => void;
}

const useMeant = create<Meant>()((set) => ({
  of: {},
  choose: (sessionId, answer) =>
    set(({ of: { [sessionId]: _, ...others } }) => ({
      of: answer === null ? others : { ...others, [sessionId]: answer },
    })),
}));

endsWithSession(() => useMeant.setState({ of: {} }));

/** The conversation whose words stand here. Without it there is no field in which somebody could answer. */
export const InSession = createContext<string | null>(null);

export function useReply(sessionId: string) {
  const answer = useMeant(({ of }) => of[sessionId] ?? null);
  const choose = useMeant((meant) => meant.choose);
  return { answer, drop: () => choose(sessionId, null) };
}

export function ReplyButton({ text }: { text: string }) {
  const { say: words } = useWords();
  const sessionId = useContext(InSession);
  const choose = useMeant((meant) => meant.choose);
  if (sessionId === null) return null;
  return (
    <Button isSmall look="quiet" onClick={() => choose(sessionId, text)}>
      {words.reply}
    </Button>
  );
}

/** What the next message is about. The words are the ones of the model, so they stand in quotation marks and are no words of the page. */
export function About({ id, answer, onDrop }: { id: string; answer: string; onDrop: () => void }) {
  const { say: words } = useWords();
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 border-s-2 border-strong ps-3">
      <p id={id} className="min-w-0 flex-1 basis-40 text-sm wrap-anywhere text-secondary">
        {words.about} <q>{beginningOf(answer)}</q>
      </p>
      <Button isSmall look="quiet" onClick={onDrop}>
        {words.notAbout}
      </Button>
    </div>
  );
}
