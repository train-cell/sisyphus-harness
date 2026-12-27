/** The form that begins a run: what has to be done, and what the agent may do for it. */
import { type Begun, RUN_MODES, type RunMode } from "@harness/bff/wire";
import { type FormEvent, useId, useRef, useState } from "react";
import { useChange } from "../../api/change.ts";
import { LONG_MS } from "../../api/client.ts";
import { useSigned } from "../../api/session.ts";
import { isInWindow } from "../../api/sign-in-address.ts";
import { Outcome } from "../../ui/consequence.tsx";
import { useDraft } from "../../ui/draft.ts";
import { Button, Notice } from "../../ui/parts.tsx";
import { useWords } from "../../words/index.ts";

interface BeginProps {
  /** Where the goal is kept while the person writes it. */
  readonly draft: string;
  readonly onBegun: (runId: string) => void;
  /** What stands chosen at first. Beside another run that writes, it is a copy of its own. */
  readonly first?: RunMode;
  readonly rows?: number;
}

export function Begin({ draft, onBegun, first = "ask", rows = 6 }: BeginProps) {
  const words = useWords();
  const { project } = useSigned();
  const { text: goal, write, sent } = useDraft(draft);
  const id = useId();
  const [mode, setMode] = useState<RunMode>(first);
  const [isEmpty, setEmpty] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const { state, send } = useChange<{ goal: string; mode: RunMode }, Begun>({
    ...{ method: "POST", path: "/runs", touches: ["/runs"], within: LONG_MS },
    onDone: ({ run_id }) => onBegun(run_id),
  });
  const isBusy = state.at === "sending";

  const begin = async (event: FormEvent) => {
    event.preventDefault();
    if (goal.trim() === "") {
      setEmpty(true);
      field.current?.focus();
      return;
    }
    if (await send({ goal, mode })) sent(goal);
  };

  if (project === null)
    return (
      <p className="max-w-prose text-secondary">
        {isInWindow() ? words.start.noFolder : words.start.noProject}
      </p>
    );
  return (
    <form noValidate onSubmit={(event) => void begin(event)} className="space-y-5">
      <div className="space-y-1.5">
        <label htmlFor={`${id}-goal`} className="block font-medium">
          {words.start.goal}
        </label>
        <textarea
          ref={field}
          id={`${id}-goal`}
          rows={rows}
          value={goal}
          onChange={(event) => {
            write(event.target.value);
            setEmpty(false);
          }}
          aria-invalid={isEmpty}
          aria-describedby={`${id}-hint ${id}-problem`}
          className="block w-full rounded-md border border-control bg-surface p-3"
        />
        <p id={`${id}-hint`} className="text-sm text-muted">
          {words.start.goalHint}
        </p>
        <p id={`${id}-problem`} role="alert" className="text-fail">
          {isEmpty ? words.start.noGoal : ""}
        </p>
      </div>
      <fieldset>
        <legend className="mb-2 font-medium">{words.start.mode}</legend>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-2">
          {RUN_MODES.map((one) => {
            const [name, about] = words.modes[one];
            return (
              <label
                key={one}
                className="flex gap-3 rounded-md border border-strong bg-surface p-3 hover:border-control has-checked:border-amber has-checked:bg-amber-soft"
              >
                <input
                  type="radio"
                  name={`${id}-mode`}
                  value={one}
                  checked={mode === one}
                  onChange={() => setMode(one)}
                  className="mt-1 size-4 shrink-0 accent-amber"
                />
                <span>
                  <span className="block font-medium">{name}</span>
                  <span className="block text-sm text-secondary">{about}</span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      <Button type="submit" look="main" isBusy={isBusy}>
        {isBusy ? words.start.beginning : words.start.begin}
      </Button>
      {state.at === "uncertain" ? (
        <Notice role="alert" tone="warn" sign="ask" title={words.start.uncertain}>
          <p>{words.start.onceMore}</p>
        </Notice>
      ) : (
        <Outcome state={state} />
      )}
    </form>
  );
}
