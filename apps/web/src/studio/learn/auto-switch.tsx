/**
 * Whether harmless changes come into use without the person (plan H13 "Trust", J3). It goes on only at this computer, only while Ring 0 is
 * sealed, and only when the person has typed what they allow. Off needs nothing but a click.
 */
import type { MethodResults } from "@harness/protocol";
import { useState } from "react";
import { useChange } from "../../api/change.ts";
import { Outcome } from "../../ui/consequence.tsx";
import { Dialog } from "../../ui/dialog.tsx";
import { TextField } from "../../ui/fields.tsx";
import { Button, Notice, State } from "../../ui/parts.tsx";
import { useWords } from "../../words/index.ts";
import { useLearnWords } from "./words.ts";

export type Switches = MethodResults["guards.killswitch_status"];
export type AutoPromote = Switches["autopromote"];

/** As a person types it: without a space at the ends, and in any case. */
const plainly = (text: string): string =>
  text.normalize("NFC").trim().replaceAll(/\s+/g, " ").toLocaleLowerCase();

export function AutoSwitch({
  state: { switched_on, may_promote, unsealed },
}: {
  state: AutoPromote;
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
        <Outcome
          state={state}
          {...(state.at === "done"
            ? { done: state.answer.switched_on ? words.nowOn : words.nowOff }
            : {})}
        />
      )}
    </div>
  );
}
