/**
 * Who works for this run: its helpers, and whoever does a part of it or judges it. What each was asked, what it does now or how it has ended, what it has
 * cost, and the way to its own page. The number of each is the one that `/helpers` has in the terminal. No agent gets a word from here.
 */
import type { RunAgent, RunAgents, RunView } from "@harness/bff/wire";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { get } from "../api/client.ts";
import { linkTo, runPath } from "../ui/address.ts";
import { useFormat } from "../ui/format.ts";
import { useNow } from "../ui/hooks.ts";
import { State } from "../ui/parts.tsx";
import { oneLine } from "../ui/text.ts";
import { useWords } from "../words/index.ts";
import { endOfState } from "./proof.ts";
import { nowOf, reasonOf } from "./states.ts";
import { doingText } from "./strip.tsx";
import { NOTHING, reduce } from "./timeline.ts";

/** What an agent does now stands in its own record, and nothing in the one of this run tells the page to look. */
const LOOK_MS = 3_000;

type Run = RunView["run"];
const isOpen = ({ finished_at, is_lost }: RunAgent): boolean => finished_at === null && !is_lost;

function useAgents({ run_id, receipt }: Run): RunAgents | undefined {
  const isOver = receipt !== undefined;
  const found = useQuery({
    // Once more when the run has ended: then nobody works for it any longer.
    queryKey: ["agents", run_id, isOver],
    queryFn: ({ signal }) => get<RunAgents>(`/runs/${run_id}/agents`, { signal }),
    placeholderData: (before, query) => (query?.queryKey[1] === run_id ? before : undefined),
    refetchInterval: ({ state: { data } }) =>
      isOver && data?.agents.some(isOpen) !== true ? false : LOOK_MS,
  });
  return found.data;
}

export function Agents({ run }: { run: Run }) {
  const { agents: words } = useWords();
  const format = useFormat();
  const id = useId();
  const found = useAgents(run);
  // Without one there is nothing to say, and a list that cannot be read has the words of the connection above it.
  if (found === undefined || found.agents.length === 0) return null;
  const { agents, more } = found;
  const atWork = agents.filter(isOpen).length;
  return (
    <section aria-labelledby={id} className="rounded-md border border-strong bg-surface p-3">
      <details open>
        <summary id={id} className="cursor-pointer">
          {words.title} · {words.how(format.number(agents.length + more), format.number(atWork))}
        </summary>
        <ol className="mt-1 divide-y divide-subtle">
          {agents.map((agent, at) => (
            <Row key={agent.run_id} agent={agent} at={at + 1} />
          ))}
        </ol>
        {more > 0 && (
          <p className="mt-2 text-sm text-secondary">{words.more(format.number(more))}</p>
        )}
      </details>
    </section>
  );
}

function Row({ agent, at }: { agent: RunAgent; at: number }) {
  const words = useWords();
  const format = useFormat();
  const now = useNow(isOpen(agent));
  const { run_id, asked, created_at, finished_at, cost_usd, is_unpriced } = agent;
  const state = nowOf(agent);
  const reason = reasonOf(agent);
  const end = endOfState(state, words);
  const isAtWork = state === "running" || state === "verifying";
  const { doing } = reduce(
    NOTHING,
    agent.newest.map((event) => ({ type: "event", event }) as const),
  );
  const cost = is_unpriced
    ? words.agents.noPrice
    : cost_usd === null
      ? words.checks.unknownCost
      : format.money(cost_usd);
  const worked = (finished_at === null ? now : Date.parse(finished_at)) - Date.parse(created_at);
  return (
    <li className="py-2">
      <p className="min-w-0 break-words">
        <a {...linkTo(runPath(run_id))} className="underline underline-offset-4 hover:text-amber">
          {words.agents.name(at)}: {oneLine(asked, 200)}
        </a>
      </p>
      <div className="flex flex-wrap items-baseline gap-x-3 text-sm">
        <State sign={end.sign} tone={isAtWork ? "warn" : end.tone} isAtWork={isAtWork}>
          {isAtWork && doing.what !== "nothing" ? doingText(doing, words, format) : end.text}
          {reason !== null && !isAtWork && (
            <span className="font-normal text-secondary">
              {" – "}
              {words.reasons[reason] ?? reason.replaceAll("_", " ")}
            </span>
          )}
        </State>
        <span className="text-secondary">
          {format.duration(worked)} · {cost}
        </span>
      </div>
    </li>
  );
}
