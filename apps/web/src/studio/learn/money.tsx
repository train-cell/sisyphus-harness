/**
 * /learn/money (plan §10.5; M7.4 R10): the limits of the owner with what is used and held of each, what is held back, why automatic
 * experiments wait, and the way out of the pause of a month that has cost more than it saved. Only the person ends that pause, and the page
 * says it is over when the kernel has said so. Every number that nobody measured is said so.
 */

import type { BudgetRow, BudgetView } from "@harness/bff/wire";
import type { MethodResults } from "@harness/protocol";
import { BRAND } from "@harness/protocol/brand";
import { type ReactNode, useState } from "react";
import { useChange } from "../../api/change.ts";
import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { linkTo } from "../../ui/address.ts";
import { ConsequenceButton } from "../../ui/consequence.tsx";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Fact, Facts, State } from "../../ui/parts.tsx";
import { Table } from "../../ui/table.tsx";
import { exposed } from "../../ui/text.ts";
import type { Switches } from "./auto-switch.tsx";
import { useChangeWords } from "./change-words.ts";
import { LearnPage } from "./head.tsx";
import { useKept } from "./kept.ts";
import { useMoney } from "./measures.tsx";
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

type Accounts = MethodResults["promotion.accounts"];
type Pause = NonNullable<Accounts["pause"]>;

const LOOK_AGAIN_MS = 10_000;

export default function Money(_: PageProps) {
  const words = useLearnWords().money;
  const budget = useRead<BudgetView>("/budget");
  const brakes = useRead<Brakes>("/brake", { every: LOOK_AGAIN_MS });
  const switches = useRead<Switches>("/killswitch", { every: LOOK_AGAIN_MS });
  const accounts = useRead<Accounts>("/evolve/economics?limit=1", { every: LOOK_AGAIN_MS });
  // The way of the terminal stands here also for a session that may not read the pause or end it, for example a phone.
  const isInTerminal =
    accounts.data === undefined ? accounts.isError : accounts.data.pause !== null;
  return (
    <LearnPage path="/learn/money" about={words.about}>
      <Loaded found={accounts}>{(all) => <LastDays all={all} />}</Loaded>
      <Loaded found={budget}>
        {(view) => (
          <Loaded found={brakes}>
            {(held) => (
              <Page view={view} brakes={held}>
                <Loaded found={switches}>
                  {(all) => (
                    <Loaded found={accounts}>
                      {({ pause }) => (
                        <Experiments
                          reasons={[
                            ...(all.evolution_enabled
                              ? []
                              : [all.growth_enabled ? ("changesOff" as const) : ("off" as const)]),
                            ...(all.evolution_enabled && !all.growth_enabled
                              ? ["partsOff" as const]
                              : []),
                            ...(held.everybody.holds || held.models.some(({ row }) => row.holds)
                              ? ["stopped" as const]
                              : []),
                            ...(view.state === "unreadable" ? ["limits" as const] : []),
                          ]}
                          pause={pause}
                        />
                      )}
                    </Loaded>
                  )}
                </Loaded>
              </Page>
            )}
          </Loaded>
        )}
      </Loaded>
      {isInTerminal && (
        <p className="text-sm">{words.goOnCommand(`${BRAND.command} evolve go-on`)}</p>
      )}
    </LearnPage>
  );
}

function Page({
  view,
  brakes,
  children,
}: {
  view: BudgetView;
  brakes: Brakes;
  children: ReactNode;
}) {
  const words = useLearnWords();
  const stopped = [
    ...(brakes.everybody.holds
      ? [words.money.stopped(words.money.everybody, brakes.everybody.failed)]
      : []),
    ...brakes.models
      .filter(({ row }) => row.holds)
      .map((one) =>
        words.money.stopped(exposed(`${one.provider_id}/${one.model_id}`), one.row.failed),
      ),
  ];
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
        <section aria-labelledby="money-limits" className="space-y-3">
          <h2 id="money-limits" className="text-lg font-semibold">
            {words.money.month}
          </h2>
          <p className="text-sm text-secondary">{words.money.monthNote}</p>
          <Limits rows={view.rows} />
          {view.wrong_days.length === 0 ? null : (
            <p className="text-sm text-secondary">
              {words.money.wrongDays(view.wrong_days.map((day) => exposed(day)).join(", "))}
            </p>
          )}
        </section>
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

      <section aria-labelledby="money-waits" className="space-y-3">
        <h2 id="money-waits" className="text-lg font-semibold">
          {words.money.waits}
        </h2>
        {children}
      </section>
    </>
  );
}

/** Why no experiment begins by itself now. A pause that the person has just ended stays here until they leave, with how it went. */
function Experiments({
  reasons,
  pause,
}: {
  reasons: readonly ("off" | "changesOff" | "partsOff" | "stopped" | "limits")[];
  pause: Pause | null;
}) {
  const words = useLearnWords().money;
  const { all, keep } = useKept(pause === null ? [] : [pause], ({ began_at }) => began_at ?? "");
  return (
    <>
      {reasons.length === 0 && all.length === 0 && <p className="text-sm">{words.waitsNone}</p>}
      {reasons.map((reason) => (
        <p key={reason} className="text-sm">
          {words.waitsFor[reason]}{" "}
          {reason !== "limits" && (
            <a {...linkTo("/learn/safety")} className="underline underline-offset-4">
              {words.toSafety}
            </a>
          )}
        </p>
      ))}
      {all.map(({ one, isHere }) => (
        <OnePause key={one.began_at ?? ""} pause={one} isOn={isHere} keep={() => keep(one)} />
      ))}
    </>
  );
}

function OnePause({
  pause: { began_at, month },
  isOn,
  keep,
}: {
  pause: Pause;
  isOn: boolean;
  keep: () => void;
}) {
  const words = useLearnWords().money;
  const changeWords = useChangeWords();
  const format = useFormat();
  const change = useChange<{ began_at: string | null }, { ended: Pause | null }>({
    method: "POST",
    path: "/evolve/go-on",
    touches: ["/evolve/"],
  });
  const { state } = change;
  const [isAsking, setAsking] = useState(false);
  // The kernel has no such pause any more. That is what counts, also when its answer to this page got lost. Only a window that is open stays
  // until the person has answered it or closed it.
  if (!isOn && !isAsking)
    return (
      <div role="status">
        <State sign="check" tone="good">
          {state.at === "done" ? changeWords.mayTry.replace(/^✓ /, "") : words.wasOver}
        </State>
      </div>
    );
  return (
    <div className="space-y-3">
      {isOn && (
        <>
          <State sign="clock" tone="warn">
            {changeWords.paused}
          </State>
          <Facts>
            <Fact name={words.since}>
              {began_at === null ? words.noMoment : format.time(began_at)}
            </Fact>
            {month === null ? (
              <Fact name={words.judged}>{words.noMonth}</Fact>
            ) : (
              <Month month={month} name={words.judged} />
            )}
          </Facts>
        </>
      )}
      <ConsequenceButton
        change={change}
        onOpen={() => {
          keep();
          setAsking(true);
        }}
        onClose={() => setAsking(false)}
        // The pause that stands here. The server refuses the yes when another one has begun since.
        body={{ began_at }}
        title={words.askGoOn}
        about={
          <>
            <p>{words.willGoOn}</p>
            <p>{words.staysSo}</p>
          </>
        }
        yes={words.yesGoOn}
      >
        {words.goOn}
      </ConsequenceButton>
      <p className="text-sm text-secondary">{words.goOnNote}</p>
    </div>
  );
}

/** What learning has cost and brought in the last 30 days, as the terminal's `evolve costs` says it. A saving counts only when it is proven. */
function LastDays({
  all: { last_30_days, accounts, judged_from, pause, lessons },
}: {
  all: Accounts;
}) {
  const changeWords = useChangeWords();
  const words = useLearnWords().money;
  const format = useFormat();
  const money = useMoney();
  const isEarly = pause === null && judged_from !== null && Date.parse(judged_from) > Date.now();
  const tries = lessons.last_30_days;
  const hasTries = tries.tokens > 0 || tries.cost_usd > 0 || !tries.is_cost_known;
  return (
    <section aria-labelledby="money-days" className="space-y-3">
      <h2 id="money-days" className="text-lg font-semibold">
        {changeWords.lastDays}
      </h2>
      {accounts.length === 0 ? (
        <p className="text-sm">{changeWords.noTrials}</p>
      ) : (
        <Facts>
          <Month month={last_30_days} name={words.time} />
        </Facts>
      )}
      {isEarly && (
        <p className="text-sm text-secondary">{changeWords.judgedFrom(format.day(judged_from))}</p>
      )}
      {hasTries && (
        <p className="text-sm text-secondary">
          {changeWords.lessons}: {format.number(tries.tokens)} {words.tokens} · {money.spent(tries)}
          . {changeWords.lessonsFree}
        </p>
      )}
    </section>
  );
}

/** A month in numbers: tokens and money stand side by side, and nobody adds them. */
function Month({
  month: { from_utc, to_utc, spent, saved, measure, result },
  name,
}: {
  month: NonNullable<Pause["month"]>;
  name: string;
}) {
  const words = useLearnWords().money;
  const changeWords = useChangeWords();
  const format = useFormat();
  const money = useMoney();
  const both = (one: typeof spent) =>
    `${format.number(one.tokens)} ${words.tokens} · ${money.spent(one)}`;
  const size = Math.abs(result);
  const amount = measure === "usd" ? format.money(size) : `${format.number(size)} ${words.tokens}`;
  return (
    <>
      <Fact name={name}>{words.fromTo(format.time(from_utc), format.time(to_utc))}</Fact>
      <Fact name={words.spent}>{both(spent)}</Fact>
      <Fact name={words.saved}>{both(saved)}</Fact>
      <Fact name={words.result}>
        {result === 0
          ? changeWords.even
          : result > 0
            ? changeWords.paidOff(amount)
            : changeWords.lost(amount)}
      </Fact>
    </>
  );
}

function Limits({ rows }: { rows: readonly BudgetRow[] }) {
  const words = useLearnWords().money;
  return (
    <Table
      caption={words.table}
      rows={rows}
      keyOf={(row) => `${row.scope}/${row.name ?? ""}`}
      columns={[
        {
          name: words.month,
          show: ({ scope, name }) => (
            <>
              {words.scopes[scope]}
              {name === null ? null : <span className="block text-xs">{exposed(name)}</span>}
            </>
          ),
        },
        {
          name: words.limit,
          isNumber: true,
          show: (row) => (
            <Amount tokens={row.limit_tokens} usd={row.limit_usd} empty={words.notSet} />
          ),
        },
        {
          name: words.used,
          isNumber: true,
          show: (row) => (
            <Amount tokens={row.used_tokens} usd={row.used_usd} empty={words.notMeasured} />
          ),
        },
        {
          name: words.held,
          isNumber: true,
          show: (row) => <Amount tokens={row.held_tokens} usd={null} empty={words.notMeasured} />,
        },
        {
          name: words.left,
          isNumber: true,
          show: (row) => (
            <Amount tokens={row.left_tokens} usd={row.left_usd} empty={words.notMeasured} />
          ),
        },
      ]}
    />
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
