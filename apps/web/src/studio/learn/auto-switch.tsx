/**
 * Whether harmless changes come into use without the person (plan H13 "Trust", J3). It goes on only at this computer, only while Ring 0 is
 * sealed, and only when the person has typed what they allow. Off needs nothing but a click.
 */
import type { MethodResults } from "@harness/protocol";
import { type ReactNode, useState } from "react";
import { type Sent, useChange } from "../../api/change.ts";
import { Outcome } from "../../ui/consequence.tsx";
import { Dialog } from "../../ui/dialog.tsx";
import { TextField } from "../../ui/fields.tsx";
import { Button, Notice, State } from "../../ui/parts.tsx";
import { useWords } from "../../words/index.ts";
import { useLearnWords } from "./words.ts";

export type Switches = MethodResults["guards.killswitch_status"];
export type AutoPromote = Switches["autopromote"];

/**
 * What stands beside a switch after an answer. A press that was repeated gets the answer of the first time, and the switch can have moved
 * since: then what was read counts, and not what was answered. An answer that could not be read again (`isOld`) says nothing new.
 */
export function SwitchSaid({
  state,
  isOn,
  isOld,
  done,
}: {
  state: Sent<boolean>;
  isOn: boolean;
  isOld: boolean;
  done: ReactNode;
}) {
  const { kill, movedSince, itIsNow } = useLearnWords().safety;
  if (state.at === "done" && state.answer !== isOn && !isOld)
    return (
      <Notice role="alert" tone="warn" sign="ask" title={movedSince}>
        <p>{itIsNow(isOn ? kill.on : kill.off)}</p>
      </Notice>
    );
  return <Outcome state={state} done={done} />;
}

/** The answer of the kernel about one switch. */
export const answerOf = <T,>(state: Sent<T>, isOnIn: (answer: T) => boolean): Sent<boolean> =>
  state.at === "done" ? { at: "done", answer: isOnIn(state.answer) } : state;

/** As a person types it: without a space at the ends, and in any case. */
const plainly = (text: string): string =>
  text.normalize("NFC").trim().replaceAll(/\s+/g, " ").toLocaleLowerCase();

export function AutoSwitch({
  state: { switched_on, may_promote, unsealed },
  isOld,
}: {
  state: AutoPromote;
  /** The page could not read it again. */
  isOld: boolean;
}) {
  const usual = useWords();
  const words = useLearnWords().safety.auto;
  const [isOpen, setOpen] = useState(false);
  /** How it stood when the person was asked. The question and its answer are about that, also when the switch has moved meanwhile. */
  const [wasOn, setWasOn] = useState(switched_on);
  const [typed, setTyped] = useState("");
  const change = useChange<{ enabled: boolean }, AutoPromote>({
    method: "PUT",
    path: "/autopromote",
    touches: ["/autopromote", "/killswitch"],
  });
  const { state, send, reset } = change;
  const isBusy = state.at === "sending";
  const isSaid = wasOn || plainly(typed) === plainly(words.phrase);
  const mayTurn = switched_on || unsealed === null;
  const go = () => {
    if (isSaid) void send({ enabled: !wasOn }).then((isDone) => isDone && setOpen(false));
  };
  return (
    <div className="space-y-3">
      <p>
        <State
          sign={may_promote ? "check" : switched_on ? "warn" : "skip"}
          tone={may_promote ? "warn" : switched_on ? "warn" : "quiet"}
        >
          {may_promote ? words.on : switched_on ? words.onUnsealed : words.off}
        </State>
      </p>
      <p className="text-secondary">
        {may_promote ? words.onMeans : switched_on ? words.onUnsealedMeans : words.offMeans}
      </p>
      {mayTurn ? (
        <Button
          look={switched_on ? "danger" : "usual"}
          onClick={() => {
            reset();
            setWasOn(switched_on);
            setTyped("");
            setOpen(true);
          }}
        >
          {switched_on ? words.turnOff : words.turnOn}
        </Button>
      ) : (
        <Notice tone="quiet" sign="warn" title={words.needsSeal}>
          <p>{words.needsSealAbout}</p>
        </Notice>
      )}
      <Dialog
        isOpen={isOpen}
        title={wasOn ? words.askOff : words.askOn}
        onClose={() => setOpen(false)}
      >
        <div className="space-y-3 text-secondary">
          <p>{wasOn ? words.willOff : words.willOn}</p>
          {!wasOn && <p>{words.stillYours}</p>}
        </div>
        {!wasOn && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!isBusy) go();
            }}
          >
            <TextField
              label={words.typeThis(words.phrase)}
              value={typed}
              onChange={setTyped}
              most={80}
            />
          </form>
        )}
        <Outcome state={state} />
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => setOpen(false)}>{usual.sent.no}</Button>
          <Button look="danger" isBusy={isBusy || !isSaid} onClick={go}>
            {isBusy ? usual.sent.sending : wasOn ? words.turnOff : words.turnOn}
          </Button>
        </div>
      </Dialog>
      {!isOpen && (
        <SwitchSaid
          state={answerOf(state, (answer) => answer.switched_on)}
          isOn={switched_on}
          isOld={isOld}
          done={state.at === "done" && (state.answer.switched_on ? words.nowOn : words.nowOff)}
        />
      )}
    </div>
  );
}
