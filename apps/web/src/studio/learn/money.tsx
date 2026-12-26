/**
 * /learn/money (plan §10; M7.4 R10): the limits of the owner with what is used and held of each, what is held back, why automatic experiments
 * wait, and where "go on" is said. The page reads the limits and the brakes and changes nothing. Every number that nobody measured is said so.
 */

import type { BudgetRow, BudgetView } from "@harness/bff/wire";
import { BRAND } from "@harness/protocol/brand";
import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { exposed } from "../../ui/text.ts";
import { LearnPage } from "./head.tsx";
import { useLearnWords } from "./words.ts";

/** The brakes of the models and of everybody: a brake holds when it has stopped the changes after bad ones. */
interface Brakes {
  readonly everybody: { readonly failed: number; readonly holds: boolean };
  readonly models: readonly {
    readonly provider_id: string;
    readonly model_id: string;
    readonly row: { readonly failed: number; readonly holds: boolean };
  }[];
}

export default function Money(_: PageProps) {
  const words = useLearnWords();
  const budget = useRead<BudgetView>("/budget");
  const brakes = useRead<Brakes>("/brake");
  return (
    <LearnPage path="/learn/money" about={words.money.about}>
      <Loaded found={budget}>
        {(view) => <Loaded found={brakes}>{(held) => <Page view={view} brakes={held} />}</Loaded>}
      </Loaded>
    </LearnPage>
  );
}

function Page({ view, brakes }: { view: BudgetView; brakes: Brakes }) {
  const words = useLearnWords();
  const stopped = [
    ...(brakes.everybody.holds
      ? [words.money.stopped(words.money.everybody, brakes.everybody.failed)]
      : []),
    ...brakes.models
      .filter(({ row }) => row.holds)
      .map((one) => words.money.stopped(`${one.provider_id}/${one.model_id}`, one.row.failed)),
  ];
  const waiting = view.state === "unreadable" || stopped.length > 0;
  return (
    <>
      {view.state === "unreadable" ? (
        <p className="text-sm">
          {words.money.unreadable}
          {view.reason === null ? null : (
            <>
              {" "}
              <span className="text-secondary">{exposed(view.reason)}</span>
            </>
          )}
        </p>
      ) : (
        <div className="space-y-3">
          <h2 className="text-lg font-semibold">{words.money.month}</h2>
          <p className="text-sm text-secondary">{words.money.monthNote}</p>
          <Limits rows={view.rows} />
        </div>
      )}

      <section aria-labelledby="money-held" className="space-y-2">
        <h2 id="money-held" className="text-lg font-semibold">
          {words.money.heldBack}
        </h2>
        {stopped.length === 0 ? (
          <p className="text-sm">{words.money.heldNone}</p>
        ) : (
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {stopped.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="money-waits" className="space-y-2">
        <h2 id="money-waits" className="text-lg font-semibold">
          {words.money.waits}
        </h2>
        <p className="text-sm">{waiting ? words.money.waitsBecause : words.money.waitsNone}</p>
        <p className="text-sm">{words.money.goOnCommand(`${BRAND.command} evolve go-on`)}</p>
        {view.wrong_days.length === 0 ? null : (
          <p className="text-sm text-secondary">
            {words.money.wrongDays(view.wrong_days.map((day) => exposed(day)).join(", "))}
          </p>
        )}
      </section>

      <section aria-labelledby="money-go" className="space-y-2">
        <h2 id="money-go" className="text-lg font-semibold">
          {words.money.goOn}
        </h2>
        <p className="text-sm">{words.money.goOnNote}</p>
      </section>
    </>
  );
}

function Limits({ rows }: { rows: readonly BudgetRow[] }) {
  const words = useLearnWords();
  return (
    <section
      className="overflow-x-auto"
      aria-label={words.money.month}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a box that scrolls has to be reached with the keyboard
      tabIndex={0}
    >
      <table className="w-full min-w-[32rem] border-collapse text-left text-sm">
        <thead>
          <tr className="border-b border-subtle">
            <th scope="col" className="py-2 pr-3 font-semibold">
              {words.money.month}
            </th>
            <th scope="col" className="py-2 pr-3 font-semibold">
              {words.money.limit}
            </th>
            <th scope="col" className="py-2 pr-3 font-semibold">
              {words.money.used}
            </th>
            <th scope="col" className="py-2 pr-3 font-semibold">
              {words.money.held}
            </th>
            <th scope="col" className="py-2 font-semibold">
              {words.money.left}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={`${row.scope}/${row.name ?? ""}`} className="border-b border-subtle align-top">
              <th scope="row" className="py-2 pr-3 font-normal">
                {words.money.scopes[row.scope]}
                {row.name === null ? null : (
                  <span className="block text-xs">{exposed(row.name)}</span>
                )}
              </th>
              <td className="py-2 pr-3">
                <Amount tokens={row.limit_tokens} usd={row.limit_usd} empty={words.money.notSet} />
              </td>
              <td className="py-2 pr-3">
                <Amount
                  tokens={row.used_tokens}
                  usd={row.used_usd}
                  empty={words.money.notMeasured}
                />
              </td>
              <td className="py-2 pr-3">
                <Amount tokens={row.held_tokens} usd={null} empty={words.money.notMeasured} />
              </td>
              <td className="py-2">
                <Amount
                  tokens={row.left_tokens}
                  usd={row.left_usd}
                  empty={words.money.notMeasured}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** A sum in money and in tokens. Where the kernel has neither, the page says what it is: a limit that is not set, or a number not measured. */
function Amount({
  tokens,
  usd,
  empty,
}: {
  tokens: number | null;
  usd: number | null;
  empty: string;
}) {
  const words = useLearnWords();
  const format = useFormat();
  if (tokens === null && usd === null) return <>{empty}</>;
  return (
    <>
      {usd === null ? null : <span className="block">{format.money(usd)}</span>}
      {tokens === null ? null : (
        <span className="block text-xs text-secondary">
          {format.number(tokens)} {words.money.tokens}
        </span>
      )}
    </>
  );
}
