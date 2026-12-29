/**
 * The analytics of this computer (plan §15; M7.4 R17): what the tasks of this month have cost, by kind of task, as the terminal's `costs`
 * counts them, and the record numbers of the last runs. A cost that nobody measured is "not measured", never 0. A known part of a cost stays
 * with "and more" where some of it is not known, as the terminal says it. Both reads say that they are reading, and say what went wrong.
 */

import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { useFormat } from "../../ui/format.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Page } from "../../ui/page.tsx";
import { Table } from "../../ui/table.tsx";
import { exposed } from "../../ui/text.ts";
import { useChangeWords } from "../learn/change-words.ts";
import { useReviewWords } from "../review/words.ts";
import { useAnalyticsWords } from "./words.ts";

/** A count that may not be known: `sum` is what is known, `unknown` how many are not. */
interface Counted {
  readonly sum: number;
  readonly unknown: number;
}
interface Group {
  readonly taskClass: string;
  readonly tries: number;
  readonly verified: number;
  readonly inputFresh: Counted;
  readonly inputCached: Counted;
  readonly output: Counted;
  readonly usd: Counted;
  /** So many tries have no price, because a model on this computer did them. */
  readonly unpriced: number;
  readonly usdPerVerified: number | null;
}
interface CostsView {
  readonly since: string | null;
  readonly report: {
    readonly groups: readonly Group[];
    readonly all: Group & { readonly cacheShare: number | null };
  };
  readonly isWhole: boolean;
  readonly shared: { readonly tokens: number | null; readonly usd: number | null };
  /** Tokens of requests that did not say what they have used. They count with the most that it can be. */
  readonly at_most_tokens: number;
  /** A later day than today that the clock has said before. The limits count all use since then. */
  readonly later_day: string | null;
}

/** The numbers this computer has recorded (`GET /api/v1/record-numbers`); each one is null when nobody has measured it. */
interface Measured {
  readonly count: number;
  readonly sum: number;
}
/** One kind of change that was looked at, by its ring and its state (the verdict). */
interface ChangeCount {
  readonly ring: string;
  readonly verdict: string;
  readonly count: number;
}
interface Recorded {
  readonly since: number;
  readonly runs: number;
  readonly most_before: number | null;
  readonly turns: number | null;
  readonly ttft: Measured | null;
  readonly tps: Measured | null;
  readonly changes: { readonly items: readonly ChangeCount[]; readonly newest: number | null };
}

export default function Analytics(_: PageProps) {
  const words = useAnalyticsWords();
  const costs = useRead<CostsView>("/costs");
  const records = useRead<{ readonly recorded: Recorded | null }>("/record-numbers");
  return (
    <Page title={words.title} about={words.about}>
      <p className="text-sm text-secondary">{words.nothingLeaves}</p>
      <Loaded found={costs}>{(view) => <Costs view={view} />}</Loaded>
      <section className="space-y-2" aria-labelledby="records-title">
        <h2 id="records-title" className="text-lg font-semibold">
          {words.records.title}
        </h2>
        <p className="text-sm text-secondary">{words.records.about}</p>
        <Loaded found={records}>{({ recorded }) => <Records recorded={recorded} />}</Loaded>
      </section>
    </Page>
  );
}

/** The known part of a count, as the terminal says it: the sum, and "and more" where some is not known. */
function Known({ value, words }: { value: Counted; words: (sum: number) => string }) {
  const word = useAnalyticsWords();
  if (value.unknown === 0) return <>{words(value.sum)}</>;
  if (value.sum === 0) return <>{word.notMeasured}</>;
  return (
    <>
      {words(value.sum)} {word.andMore}
    </>
  );
}

/** The money that is known. Work of a model on this computer has no price, and that is said and never shown as 0 (plan §11.3). */
function Money({ group: { usd, unpriced, tries } }: { group: Group }) {
  const words = useAnalyticsWords();
  const format = useFormat();
  if (unpriced === tries) return <>{words.unpriced}</>;
  return (
    <>
      <Known value={usd} words={(sum) => format.money(sum)} />
      {unpriced === 0 ? null : `, ${words.withoutPrice(format.number(unpriced))}`}
    </>
  );
}

function Costs({ view }: { view: CostsView }) {
  const words = useAnalyticsWords();
  const format = useFormat();
  const { groups, all } = view.report;
  if (groups.length === 0) return <Empty sign="find" title={words.noTasks} />;
  const most = Math.max(0, ...groups.map((group) => group.usd.sum));
  const number = (value: number) => format.number(value);
  const money = (value: number) => format.money(value);
  // Tokens that nobody has billed are work of a model on this computer.
  const sharedMoney = ({ tokens, usd }: CostsView["shared"]) =>
    usd === null ? words.noPrice : usd === 0 && tokens !== 0 ? words.unpriced : money(usd);
  const read = (group: Group): Counted => ({
    sum: group.inputFresh.sum + group.inputCached.sum,
    unknown: Math.max(group.inputFresh.unknown, group.inputCached.unknown),
  });
  return (
    <div className="space-y-4">
      {view.since === null ? null : (
        <p className="text-sm">{words.since(view.since.slice(0, 7))}</p>
      )}
      {view.isWhole ? null : <p className="text-sm text-secondary">{words.incomplete}</p>}
      <ul className="space-y-3">
        {groups.map((group) => (
          <li key={group.taskClass} className="space-y-1">
            <div className="flex flex-wrap items-baseline gap-x-3">
              <span className="font-semibold">{group.taskClass.replaceAll("_", " ")}</span>
              <span className="tabular-nums text-sm">
                <Money group={group} />
              </span>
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
      <Table
        caption={words.chart}
        rows={[...groups, ...(groups.length > 1 ? [{ ...all, taskClass: words.total }] : [])]}
        keyOf={(group) => group.taskClass}
        columns={[
          {
            name: words.column.kind,
            isName: true,
            show: ({ taskClass }) =>
              taskClass === words.total ? taskClass : taskClass.replaceAll("_", " "),
          },
          { name: words.column.tries, isNumber: true, show: ({ tries }) => number(tries) },
          { name: words.column.verified, isNumber: true, show: ({ verified }) => number(verified) },
          {
            name: words.read,
            isNumber: true,
            show: (group) => <Known value={read(group)} words={number} />,
          },
          {
            name: words.written,
            isNumber: true,
            show: ({ output }) => <Known value={output} words={number} />,
          },
          {
            name: words.column.cost,
            isNumber: true,
            show: (group) => <Money group={group} />,
          },
          {
            name: words.perPassed,
            isNumber: true,
            show: ({ verified, usdPerVerified, unpriced }) => {
              if (verified === 0) return words.none;
              if (unpriced > 0) return words.unpriced;
              return usdPerVerified === null ? words.notMeasured : money(usdPerVerified);
            },
          },
        ]}
      />
      <p className="text-sm text-secondary">{words.finishedMeans}</p>
      <p className="text-sm text-secondary">
        {all.cacheShare === null ? words.noCache : words.cache(format.percent(all.cacheShare))}
      </p>
      {all.unpriced > 0 && <p className="text-sm text-secondary">{words.unpricedMeans}</p>}
      {view.at_most_tokens > 0 && (
        <p className="text-sm text-secondary">{words.atMost(number(view.at_most_tokens))}</p>
      )}
      {view.later_day !== null && (
        <p className="text-sm text-secondary">{words.laterDay(exposed(view.later_day))}</p>
      )}
      <p className="text-sm text-secondary">
        {words.shared}:{" "}
        {view.shared.tokens === null
          ? words.notMeasured
          : `${number(view.shared.tokens)} tokens, ${sharedMoney(view.shared)}`}
      </p>
    </div>
  );
}

function Records({ recorded }: { recorded: Recorded | null }) {
  const words = useAnalyticsWords();
  const changeWords = useChangeWords();
  const { kinds } = useReviewWords();
  const format = useFormat();
  if (recorded === null) return <p className="text-sm">{words.notMeasured}</p>;
  const count = (n: number | null) => (n === null ? words.notMeasured : format.number(n));
  const mean = (m: Measured | null) =>
    m === null || m.count === 0 ? words.notMeasured : format.number(m.sum / m.count);
  const since = format.day(new Date(recorded.since).toISOString());
  return (
    <>
      <p className="text-sm text-secondary">{words.records.since(since)}</p>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-secondary">{words.records.runs}</dt>
          <dd className="tabular-nums">{count(recorded.runs)}</dd>
          {recorded.most_before === null ? null : (
            <dd className="text-xs text-secondary">
              {words.records.onlyNewestRuns(format.number(recorded.runs))}
            </dd>
          )}
        </div>
        <div>
          <dt className="text-secondary">{words.records.turns}</dt>
          <dd className="tabular-nums">{count(recorded.turns)}</dd>
        </div>
        <div>
          <dt className="text-secondary">{words.records.ttft}</dt>
          <dd className="tabular-nums">
            {recorded.ttft === null || recorded.ttft.count === 0
              ? words.notMeasured
              : format.duration((recorded.ttft.sum / recorded.ttft.count) * 1_000)}
          </dd>
        </div>
        <div>
          <dt className="text-secondary">{words.records.tps}</dt>
          <dd className="tabular-nums">{mean(recorded.tps)}</dd>
        </div>
        <div className="col-span-2 sm:col-span-3">
          <dt className="text-secondary">{words.records.changes}</dt>
          <dd>
            {recorded.changes.items.length === 0 ? (
              words.records.noChanges
            ) : (
              <ul className="mt-1 space-y-1">
                {recorded.changes.items.map((item: ChangeCount) => (
                  <li key={`${item.ring}/${item.verdict}`} className="tabular-nums">
                    {stateOf(item.verdict, changeWords.states)}: {format.number(item.count)}{" "}
                    <span className="text-xs text-secondary">
                      (
                      {(kinds as Readonly<Record<string, string>>)[item.ring] ?? exposed(item.ring)}
                      )
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {recorded.changes.newest === null ? null : (
              <p className="text-xs text-secondary">
                {words.records.onlyNewestChanges(format.number(recorded.changes.newest))}
              </p>
            )}
          </dd>
        </div>
      </dl>
    </>
  );
}

/** The words of a change's state, as the terminal has them; a state that has no words stands as its code. */
function stateOf(verdict: string, states: Readonly<Record<string, string>>): string {
  return Object.hasOwn(states, verdict) ? (states[verdict] ?? verdict) : verdict;
}
