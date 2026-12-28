/**
 * A new tool for what was missing (plan §10.7, H3): the person says what is missing, or takes a row of the list, and the engine looks first
 * for what is there already. What it makes waits for its trial and for a yes on the page of the change. The work goes on when the page closes.
 */
import type { Growing } from "@harness/bff/wire";
import { useState } from "react";
import { useChange } from "../../api/change.ts";
import { useSigned } from "../../api/session.ts";
import { changePath } from "../../ui/address.ts";
import { ConsequenceButton, Outcome } from "../../ui/consequence.tsx";
import { TextField } from "../../ui/fields.tsx";
import { useLayout } from "../../ui/layout.ts";
import { Button, CommandLine, LinkButton, State } from "../../ui/parts.tsx";
import { exposed } from "../../ui/text.ts";
import { useLearnWords } from "./words.ts";

const GAPS = "/evolve/gaps";
const MOST_LETTERS = 300;
const useGrow = <Body extends object>() =>
  useChange<Body>({ method: "POST", path: "/evolve/grow", touches: [GAPS] });

export function Grow({
  growing,
  wish,
  onWish,
}: {
  growing: Growing | null;
  wish: string;
  onWish: (wish: string) => void;
}) {
  const words = useLearnWords().gaps.grow;
  const { command } = useSigned();
  const language = useLayout((state) => state.language);
  const begin = useGrow<{ capability: string; language: string; is_new: boolean }>();
  const [isNew, setNew] = useState(false);
  const capability = wish.trim();
  return (
    <section className="mt-6 max-w-prose space-y-3" aria-labelledby="grow-title">
      <h2 id="grow-title" className="text-lg font-semibold">
        {words.title}
      </h2>
      <p className="text-secondary">{words.text}</p>
      {growing !== null && <Work growing={growing} onNew={() => setNew(true)} isNew={isNew} />}
      {growing?.state !== "works" && (
        <>
          <TextField
            label={words.field}
            hint={words.hint}
            value={wish}
            most={MOST_LETTERS}
            onChange={(value) => {
              setNew(false);
              onWish(value);
            }}
          />
          <ConsequenceButton
            change={begin}
            body={{ capability, language, is_new: isNew }}
            look="main"
            title={words.askTitle}
            about={
              <>
                <p>{capability === "" ? words.askGap : words.askFor(exposed(capability))}</p>
                <p>{words.askAbout}</p>
              </>
            }
            yes={words.yes}
          >
            {words.begin}
          </ConsequenceButton>
          <p className="text-sm text-secondary">{words.terminal}</p>
          <CommandLine>{`${command} grow --model PROVIDER/MODEL --yes`}</CommandLine>
        </>
      )}
    </section>
  );
}

const SIGNS = {
  works: ["work", "warn"],
  made: ["check", "good"],
  nothing: ["skip", "quiet"],
  failed: ["warn", "bad"],
  stopped: ["pause", "warn"],
} as const;

/** The work that goes on, or how the last one ended. The words of the engine are text of the engine and of a model, so they stand as text. */
function Work({ growing, isNew, onNew }: { growing: Growing; isNew: boolean; onNew: () => void }) {
  const words = useLearnWords().gaps.grow;
  const stop = useGrow<{ stop: true }>();
  const { state, capability, steps, said, candidate_id, is_found } = growing;
  const [sign, tone] = SIGNS[state];
  return (
    <div className="space-y-2 rounded-md border border-subtle p-3">
      <p className="font-medium empty:hidden">{exposed(capability)}</p>
      <p role="status">
        <State sign={sign} tone={tone} isAtWork={state === "works"}>
          {words.states[state]}
        </State>
      </p>
      <ol className="space-y-1 text-sm text-secondary empty:hidden" aria-label={words.steps}>
        {steps.map((step, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: steps are only added at the end
          <li key={at}>{exposed(step)}</li>
        ))}
      </ol>
      {said !== null && <p>{exposed(said)}</p>}
      {state === "works" ? (
        <Button isBusy={stop.state.at === "sending"} onClick={() => void stop.send({ stop: true })}>
          {words.stop}
        </Button>
      ) : null}
      {candidate_id !== null && <LinkButton to={changePath(candidate_id)}>{words.look}</LinkButton>}
      {is_found && (
        <Button aria-pressed={isNew} onClick={onNew}>
          {words.notIt}
        </Button>
      )}
      <Outcome state={stop.state} />
    </div>
  );
}
