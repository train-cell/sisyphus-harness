/**
 * The analytics of this computer (plan §15; M7.4 R17): what the tasks of this month have cost, by kind of task, as the terminal's `costs`
 * counts them. A cost that nobody measured is "not measured", never 0. Each bar has its number beside it, and the table has the same numbers.
 */

import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { useFormat } from "../../ui/format.ts";
import { Empty } from "../../ui/loaded.tsx";
import { Page } from "../../ui/page.tsx";
import { useAnalyticsWords } from "./words.ts";

/** One row of the costs of a kind of task, as `GET /api/v1/costs` gives it. A count that is not known says so with `unknown`. */
interface Counted {
  readonly sum: number;
  readonly unknown: number;
}
interface Group {
  readonly taskClass: string;
  readonly tries: number;
  readonly verified: number;
  readonly usd: Counted;
}
interface CostsView {
  readonly since: string | null;
  readonly report: {
    readonly groups: readonly Group[];
    readonly all: Group;
  };
  readonly isWhole: boolean;
  readonly shared: { readonly tokens: number | null; readonly usd: number | null };
}

/** The numbers this computer has recorded (`GET /api/v1/record-numbers`); each one is null when nobody has measured it. */
interface Measured {
  readonly count: number;
  readonly sum: number;
}
interface Recorded {
  readonly runs: number;
  readonly turns: number | null;
  readonly ttft: Measured | null;
  readonly tps: Measured | null;
  readonly changes: { readonly newest: number | null };
}

export default function Analytics(_: PageProps) {
  const words = useAnalyticsWords();
  const view = useRead<CostsView>("/costs");
  return (
    <Page title={words.title} about={words.about}>
      <p className="text-sm text-secondary">{words.nothingLeaves}</p>
      {view.data === undefined ? null : <Costs view={view.data} />}
      <Records />
    </Page>
  );
}

function Records() {
  const words = useAnalyticsWords();
  const format = useFormat();
  const view = useRead<{ readonly recorded: Recorded | null }>("/record-numbers");
  if (view.data === undefined) return null;
  const recorded = view.data.recorded;
  const count = (n: number | null) => (n === null ? words.notMeasured : format.number(n));
  const mean = (m: Measured | null) =>
    m === null || m.count === 0 ? words.notMeasured : format.number(m.sum / m.count);
  return (
    <section className="space-y-2" aria-labelledby="records-title">
      <h2 id="records-title" className="text-lg font-semibold">
        {words.records.title}
      </h2>
      <p className="text-sm text-secondary">{words.records.about}</p>
      {recorded === null ? (
        <p className="text-sm">{words.notMeasured}</p>
      ) : (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-secondary">{words.records.runs}</dt>
            <dd className="tabular-nums">{count(recorded.runs)}</dd>
          </div>
          <div>
            <dt className="text-secondary">{words.records.turns}</dt>
            <dd className="tabular-nums">{count(recorded.turns)}</dd>
          </div>
          <div>
            <dt className="text-secondary">{words.records.changes}</dt>
            <dd className="tabular-nums">{count(recorded.changes.newest)}</dd>
          </div>
          <div>
            <dt className="text-secondary">{words.records.ttft}</dt>
            <dd className="tabular-nums">{mean(recorded.ttft)}</dd>
          </div>
          <div>
            <dt className="text-secondary">{words.records.tps}</dt>
            <dd className="tabular-nums">{mean(recorded.tps)}</dd>
          </div>
        </dl>
      )}
    </section>
  );
}

function Costs({ view }: { view: CostsView }) {
  const words = useAnalyticsWords();
  const format = useFormat();
  const { groups, all } = view.report;
  if (groups.length === 0) return <Empty sign="find" title={words.noTasks} />;
  const measured = groups.map((group) => group.usd.sum);
  const most = Math.max(0, ...measured);
  const money = (usd: Counted) => (usd.unknown > 0 ? words.notMeasured : format.money(usd.sum));
  return (
    <section className="space-y-4" aria-label={words.chart}>
      {view.since === null ? null : (
        <p className="text-sm">{words.since(view.since.slice(0, 7))}</p>
      )}
      {view.isWhole ? null : <p className="text-sm text-secondary">{words.incomplete}</p>}
      <ul className="space-y-3">
        {groups.map((group) => (
          <li key={group.taskClass} className="space-y-1">
            <div className="flex flex-wrap items-baseline gap-x-3">
              <span className="font-semibold">{group.taskClass}</span>
              <span className="tabular-nums text-sm">{money(group.usd)}</span>
            </div>
            {group.usd.unknown > 0 || most === 0 ? null : (
              <div className="h-3 rounded bg-elevated" aria-hidden="true">
                <div
                  className="h-3 rounded bg-amber"
                  style={{ width: `${(group.usd.sum / most) * 100}%` }}
                />
              </div>
            )}
          </li>
        ))}
      </ul>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-secondary">
            <th scope="col" className="py-1 pr-4 font-medium">
              {words.column.kind}
            </th>
            <th scope="col" className="py-1 pr-4 text-right font-medium">
              {words.column.tries}
            </th>
            <th scope="col" className="py-1 pr-4 text-right font-medium">
              {words.column.verified}
            </th>
            <th scope="col" className="py-1 text-right font-medium">
              {words.column.cost}
            </th>
          </tr>
        </thead>
        <tbody>
          {groups.map((group) => (
            <tr key={group.taskClass} className="border-t border-subtle">
              <th scope="row" className="py-1 pr-4 text-left font-normal">
                {group.taskClass}
              </th>
              <td className="py-1 pr-4 text-right tabular-nums">{format.number(group.tries)}</td>
              <td className="py-1 pr-4 text-right tabular-nums">{format.number(group.verified)}</td>
              <td className="py-1 text-right tabular-nums">{money(group.usd)}</td>
            </tr>
          ))}
          <tr className="border-t border-subtle font-semibold">
            <th scope="row" className="py-1 pr-4 text-left">
              {words.total}
            </th>
            <td className="py-1 pr-4 text-right tabular-nums">{format.number(all.tries)}</td>
            <td className="py-1 pr-4 text-right tabular-nums">{format.number(all.verified)}</td>
            <td className="py-1 text-right tabular-nums">{money(all.usd)}</td>
          </tr>
        </tbody>
      </table>
      <p className="text-sm text-secondary">
        {words.shared}:{" "}
        {view.shared.usd === null ? words.notMeasured : format.money(view.shared.usd)}
      </p>
    </section>
  );
}
