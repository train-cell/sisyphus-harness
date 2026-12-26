/**
 * The receipt of a run (plan §15 "What each receipt shows"): useful work apart from planning, repeated context, retries, checks and
 * learning, for this run and every run below it, with the decision that chose each model. The command `costs --run` has the same numbers.
 */
import type { RunCosts, Tokens } from "@harness/bff/wire";
import { useState } from "react";
import { useRead } from "../../api/read.ts";
import { linkTo } from "../../ui/address.ts";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { oneLine } from "../../ui/text.ts";
import { useReceiptWords } from "./receipt-words.ts";

const DUTIES = ["work", "planning", "retries", "checks", "learning"] as const;

/** A run that still works is read again and again, until everybody who works for it has ended. */
const AGAIN_MS = 10_000;

export const costsPath = (runId: string): string => `/runs/${encodeURIComponent(runId)}/costs`;

export function RunReceipt({ runId }: { runId: string }) {
  const words = useReceiptWords();
  const [isOpen, setOpen] = useState(false);
  const found = useRead<RunCosts>(costsPath(runId), isOpen ? { every: AGAIN_MS } : {});
  const isOpenNow = found.data?.is_open ?? false;
  if (isOpenNow !== isOpen) setOpen(isOpenNow);
  // The words need no number, so they are there at once: of a long run the numbers take a while.
  return (
    <div className="space-y-3">
      <p className="text-secondary">{words.about}</p>
      <Loaded found={found}>{(costs) => <Told costs={costs} />}</Loaded>
    </div>
  );
}

function Told({ costs }: { costs: RunCosts }) {
  const words = useReceiptWords();
  const format = useFormat();
  const { shares, repeated, commands, first_word_ms, decisions, runs, is_open, is_cut } = costs;
  const tokens = ({ tokens: known, unmeasured }: Tokens): string =>
    known === null
      ? words.notMeasured
      : unmeasured === 0
        ? format.number(known)
        : words.atLeast(format.number(known));
  // A time that was measured is never written as 0, also when it is shorter than the smallest one that is written.
  const took = (ms: number): string =>
    ms < 50 ? `< ${format.duration(100)}` : format.duration(ms);
  const time = (ms: number | null): string => (ms === null ? words.notMeasured : took(ms));
  const cell = "py-1 pl-4 text-right tabular-nums";
  return (
    <div className="space-y-3">
      {runs > 1 && <p>{words.team(runs)}</p>}
      {is_open && <p role="status">{words.open}</p>}
      {is_cut && <p>{words.cut}</p>}
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a box that scrolls must take the focus, so that the keys can scroll it; it has no control of its own */}
      <section className="overflow-x-auto" aria-label={words.table} tabIndex={0}>
        <table className="w-full text-sm wrap-normal">
          <caption className="sr-only">{words.table}</caption>
          <thead>
            <tr className="text-left text-secondary">
              <th scope="col" className="font-normal">
                {words.column.duty}
              </th>
              {[words.column.requests, words.column.tokens, words.column.time].map((name) => (
                <th key={name} scope="col" className="pl-4 text-right font-normal">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {DUTIES.map((duty) => {
              const share = shares[duty];
              const isNone = share.requests === 0;
              return (
                <tr key={duty}>
                  <th scope="row" className="py-1 text-left font-normal">
                    {words.duty[duty]}
                  </th>
                  <td className={cell}>{isNone ? words.none : format.number(share.requests)}</td>
                  <td className={cell}>{isNone ? "" : tokens(share)}</td>
                  <td className={cell}>{isNone ? "" : time(share.ms)}</td>
                </tr>
              );
            })}
            <tr>
              <th scope="row" className="py-1 text-left font-normal">
                {words.repeated}
              </th>
              <td />
              <td className={cell}>{tokens(repeated)}</td>
              <td />
            </tr>
          </tbody>
        </table>
      </section>
      <ul className="space-y-1">
        {repeated.unmeasured > 0 && <li>{words.repeatedMissing(repeated.unmeasured)}</li>}
        <li>
          {commands.count === 0
            ? words.noChecks
            : words.checks(commands.count, commands.ms === null ? null : took(commands.ms))}
        </li>
        <li>{first_word_ms === null ? words.noFirstWord : words.firstWord(took(first_word_ms))}</li>
      </ul>
      <p className="font-medium">{words.decisions}</p>
      {decisions.length === 0 ? (
        <p>{words.noDecisions}</p>
      ) : (
        <ul className="list-disc space-y-1 pl-5 wrap-anywhere">
          {decisions.map(({ run_id, duty, step, model, reason }) => (
            <li key={`${run_id}/${step}`}>
              {words.duty[duty]}: <span className="font-mono">{oneLine(model, 200)}</span>.{" "}
              {oneLine(reason, 600)}
              {run_id !== costs.run_id && (
                <>
                  {" "}
                  <a
                    {...linkTo(`/history/run/${encodeURIComponent(run_id)}`)}
                    className="whitespace-nowrap underline"
                  >
                    {words.openRun}
                  </a>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
