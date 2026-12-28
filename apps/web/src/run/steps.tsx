/** The list that the model keeps of its task (`tools.steps`): how far the work is, in the words of the model. */
import { useId } from "react";
import { useFormat } from "../ui/format.ts";
import type { Sign } from "../ui/icons.tsx";
import { State } from "../ui/parts.tsx";
import { useWords } from "../words/index.ts";
import type { StepOfRun } from "./timeline.ts";

const SIGNS = {
  open: "dot",
  now: "clock",
  done: "check",
  dropped: "skip",
} as const satisfies Record<StepOfRun["state"], Sign>;

export function Steps({ steps }: { steps: readonly StepOfRun[] }) {
  const { steps: words } = useWords();
  const format = useFormat();
  const id = useId();
  if (steps.length === 0) return null;
  const done = steps.filter(({ state }) => state === "done").length;
  return (
    <section aria-labelledby={id} className="rounded-md border border-strong bg-surface p-3">
      <details open>
        <summary id={id} className="cursor-pointer">
          {words.title} · {words.how(format.number(done), format.number(steps.length))}
        </summary>
        <ul className="mt-2 space-y-1">
          {steps.map(({ text, state }) => (
            <li key={text} className="flex flex-wrap items-baseline gap-x-2">
              <State sign={SIGNS[state]} tone={state === "done" ? "good" : "quiet"}>
                {words[state]}
              </State>
              <span className="min-w-0 break-words">{text}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-sm text-secondary">{words.about}</p>
      </details>
    </section>
  );
}
