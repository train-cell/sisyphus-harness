/**
 * A question of the model in the course of a run (plan §7.6). A choice is sent as a message of the person, as if they had typed it, and gives no
 * right. Whoever wants to say something else writes it into the line below the run. When the run has gone on, the question only stands there.
 */
import { useChange } from "../api/change.ts";
import { Outcome } from "../ui/consequence.tsx";
import { Button } from "../ui/parts.tsx";
import { Prose } from "../ui/safe-text.tsx";
import { useWords } from "../words/index.ts";
import type { Item } from "./timeline.ts";

type Asks = Extract<Item, { kind: "asks" }>;

/** `sessionId` is null where nobody can answer, such as in the history of a run. */
export function AsksLine({ item, sessionId }: { item: Asks; sessionId: string | null }) {
  return (
    <>
      <Prose text={item.question} most={12} />
      {item.isOpen && sessionId !== null ? (
        <Answers item={item} sessionId={sessionId} />
      ) : (
        item.choices.length > 0 && (
          <ol className="mt-1 list-decimal pl-5 text-secondary">
            {item.choices.map((choice) => (
              <li key={choice}>{choice}</li>
            ))}
          </ol>
        )
      )}
    </>
  );
}

function Answers({ item, sessionId }: { item: Asks; sessionId: string }) {
  const { say: words } = useWords();
  const { state, send } = useChange<{ text: string }>({
    ...{ method: "POST", path: `/sessions/${encodeURIComponent(sessionId)}/steer` },
    touches: ["/runs"],
  });
  // One answer is enough. When nobody knows whether it arrived, the same one can be sent once more and counts once.
  const isBusy = state.at === "sending" || state.at === "done";
  return (
    <div className="mt-2 space-y-2">
      <fieldset className="flex flex-wrap gap-2" disabled={isBusy}>
        <legend className="sr-only">{words.choices}</legend>
        {item.choices.map((choice) => (
          <Button key={choice} onClick={() => void send({ text: choice })}>
            {choice}
          </Button>
        ))}
        <Button look="quiet" onClick={() => void send({ text: words.noAnswerSaid })}>
          {words.noAnswer}
        </Button>
      </fieldset>
      <p className="text-sm text-muted">{words.ownAnswer}</p>
      <Outcome state={state} done={words.answered} />
    </div>
  );
}
