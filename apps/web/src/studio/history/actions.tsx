/**
 * The four things that a person can do with a run from its history (plan H13, card M7.3 "Inspect, replay, fork and rerun are clearly
 * different"). Each one has its own word, its own sign and its own sentence about what it does NOT do. Looking at a turn and replaying the
 * recording change nothing and send nothing. Forking and running again make something new, and each asks before it does.
 */
import type { Run } from "@harness/bff/wire";
import type { ReactNode } from "react";
import { linkTo } from "../../ui/address.ts";
import { Icon, type Sign } from "../../ui/icons.tsx";
import { useActionWords } from "./action-words.ts";
import { Again } from "./again.tsx";
import { Fork } from "./fork.tsx";
import { Replay } from "./replay.tsx";
import type { RunEvent } from "./turn.ts";

/** Where the figures of the turn stand on this page. */
export const FIGURES = "figures";

export function FourActions({
  run,
  sessionTurn,
  follows,
  hasEffects,
  events,
}: {
  run: Run;
  sessionTurn: number;
  follows: number;
  hasEffects: boolean;
  events: readonly RunEvent[];
}) {
  return (
    <div className="grid items-start gap-4 *:min-w-0 @min-[60rem]:grid-cols-2">
      <LookAt runId={run.run_id} />
      <Replay key={run.run_id} runId={run.run_id} events={events} />
      <Fork key={`${run.run_id}/${sessionTurn}`} run={run} sessionTurn={sessionTurn} />
      <Again run={run} hasTalkBefore={follows > 0} hasEffects={hasEffects} events={events} />
    </div>
  );
}

function LookAt({ runId }: { runId: string }) {
  const { look } = useActionWords();
  const id = encodeURIComponent(runId);
  return (
    <Card sign="find" title={look.title} about={look.about}>
      <ul className="space-y-2">
        <li>
          {/* The address of the page keeps the turn, so this place is not written into it. */}
          <button
            type="button"
            className="min-h-6 text-start underline"
            onClick={() => document.getElementById(FIGURES)?.focus()}
          >
            {look.figures}
          </button>
        </li>
        <li>
          <a {...linkTo(`/history/trace/${id}`)} className="inline-block min-h-6 underline">
            {look.waterfall}
          </a>
        </li>
        <li>
          <a {...linkTo(`/runs/${id}`)} className="inline-block min-h-6 underline">
            {look.run}
          </a>
        </li>
      </ul>
    </Card>
  );
}

export function Card({
  sign,
  title,
  about,
  children,
}: {
  sign: Sign;
  title: string;
  about: string;
  children?: ReactNode;
}) {
  return (
    <div className="rounded-md border border-control p-4">
      <h4 className="flex items-center gap-2 font-semibold">
        <Icon sign={sign} />
        {title}
      </h4>
      <p className="mt-2 text-secondary">{about}</p>
      {children !== undefined && <div className="mt-3">{children}</div>}
    </div>
  );
}
