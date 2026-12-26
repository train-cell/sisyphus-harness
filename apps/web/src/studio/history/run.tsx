/**
 * The turns of one run (plan H13 "Turn inspector", §14): the turns at the side, one turn in the middle. The turns come from the record of
 * the run, what the model had comes from the snapshot of each turn, and what the record does not keep is said so, never shown as 0.
 */

import type { RunView } from "@harness/bff/wire";
import type { RouteRecord } from "@harness/protocol";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { ApiFailed } from "../../api/client.ts";
import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { follow, type Line } from "../../run/stream.ts";
import { isRunId, linkTo, useHash } from "../../ui/address.ts";
import { useFormat } from "../../ui/format.ts";
import { Empty } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Wrong } from "../../ui/parts.tsx";
import { oneLine } from "../../ui/text.ts";
import { useWords } from "../../words/index.ts";
import { FourActions } from "./actions.tsx";
import { MonitorLink } from "./monitor.tsx";
import {
  compactionOf,
  differenceOf,
  hooksOf,
  isOwnSnapshot,
  type RunEvent,
  runTurnsOf,
  sessionTurnOf,
  slotsOf,
  type TurnSnapshot,
} from "./turn.ts";
import { useTurnWords } from "./words.ts";

type RoutePage = { readonly items: readonly RouteRecord[]; readonly next_cursor: string | null };
type Read<T> = ReturnType<typeof useRead<T>>;

export default function RunTurns({ rest }: PageProps) {
  const words = useTurnWords();
  const runId = rest[0] ?? "";
  if (!isRunId(runId))
    return (
      <Page title={words.title} about={words.about}>
        <Empty sign="find" title={words.noRun} />
      </Page>
    );
  return <Turns runId={runId} />;
}

/** The record of the run, read from its first event as the events come in. A reset starts it again. */
function useRecord(runId: string): {
  readonly events: readonly RunEvent[];
  readonly line: Line | "failed";
} {
  const [events, setEvents] = useState<readonly RunEvent[]>([]);
  const [line, setLine] = useState<Line | "failed">("opening");
  useEffect(() => {
    setEvents([]);
    setLine("opening");
    return follow(runId, 0, {
      messages: (batch) =>
        setEvents((before) => {
          const next = [...before];
          for (const message of batch) {
            if (message.type === "reset") next.length = 0;
            else if (message.type === "event") next.push(message.event);
          }
          return next;
        }),
      line: setLine,
      failed: () => setLine("failed"),
    });
  }, [runId]);
  return { events, line };
}

/** The turn that the address names, `#turn=N`. */
const askedOf = (hash: string): number | null => {
  const found = /^#turn=(\d+)$/.exec(hash);
  return found === null ? null : Number(found[1]);
};

const isMissing = (error: unknown): boolean => error instanceof ApiFailed && error.status === 404;

function Turns({ runId }: { runId: string }) {
  const words = useTurnWords();
  const common = useWords();
  const hash = useHash();
  const view = useRead<RunView>(`/runs/${encodeURIComponent(runId)}`);
  const { events, line } = useRecord(runId);
  const { numbers, follows } = useMemo(() => runTurnsOf(events), [events]);
  const asked = askedOf(hash);
  const known = asked !== null && numbers.includes(asked);
  const turn = known ? asked : (numbers[0] ?? null);
  const missingTurn =
    asked !== null && !known && (line === "ended" || line === "live") && numbers.length > 0;
  const sessionId = view.data?.run.session_id ?? null;
  const snapshotOf = (number: number) =>
    `/sessions/${encodeURIComponent(sessionId ?? "")}/snapshots/${sessionTurnOf(follows, number)}`;
  const now = useRead<TurnSnapshot>(sessionId === null || turn === null ? null : snapshotOf(turn));
  const before = useRead<TurnSnapshot>(
    sessionId === null || turn === null || turn === 1 ? null : snapshotOf(turn - 1),
  );
  const routes = useRead<RoutePage>(`/runs/${encodeURIComponent(runId)}/routes`);
  const runPath = `/history/run/${encodeURIComponent(runId)}`;

  if (view.data === undefined && view.error !== null)
    return (
      <Page title={words.title} about={words.about}>
        {isMissing(view.error) ? (
          <Empty sign="find" title={words.noRun} />
        ) : (
          <Wrong error={view.error} onAgain={() => void view.refetch()} />
        )}
      </Page>
    );

  return (
    <Page title={words.title} about={words.about}>
      <MonitorLink />
      {numbers.length === 0 ? (
        line === "ended" || line === "live" ? (
          <Empty sign="dot" title={words.noTurns} />
        ) : (
          <p role="status" className="text-secondary">
            {common.loading}
          </p>
        )
      ) : (
        // The turns stand beside the turn only when the space is wide enough at the text size that is set: a rem threshold grows with the text.
        <div className="@container">
          <div className="grid gap-8 @min-[48rem]:grid-cols-[12rem_minmax(0,1fr)]">
            <Part title={words.turns}>
              <nav aria-label={words.turns}>
                <ol className="space-y-1">
                  {numbers.map((number) => (
                    <li key={number}>
                      <a
                        {...linkTo(`${runPath}#turn=${number}`)}
                        aria-current={number === turn ? "true" : undefined}
                        className={`block rounded-md border px-3 py-2 ${
                          number === turn
                            ? "border-control bg-elevated font-semibold"
                            : "border-transparent"
                        }`}
                      >
                        {words.turnTitle(number)}
                      </a>
                    </li>
                  ))}
                </ol>
              </nav>
              <a
                {...linkTo(`/runs/${encodeURIComponent(runId)}`)}
                className="mt-4 inline-block text-sm underline"
              >
                {words.openRun}
              </a>
            </Part>

            <div className="min-w-0">
              {missingTurn || turn === null ? (
                <Empty sign="find" title={words.noTurn(String(asked))} />
              ) : (
                <Part title={words.turnTitle(turn)}>
                  <p className="text-secondary">{words.lookAt}</p>
                  {view.data !== undefined && sessionId !== null && turn !== null && (
                    <FourActions
                      runId={runId}
                      sessionId={sessionId}
                      sessionTurn={sessionTurnOf(follows, turn)}
                      goal={view.data.run.contract.goal}
                      mode={view.data.run.contract.mode}
                      hasEffects={view.data.effects.length > 0}
                      events={events}
                    />
                  )}
                  <TurnBody
                    turn={turn}
                    runId={runId}
                    now={now}
                    before={before}
                    common={common.loading}
                  />
                  <Section title={words.routes}>
                    <p className="text-secondary">{words.routesAbout}</p>
                    <RoutesList routes={routes} loading={common.loading} />
                  </Section>
                </Part>
              )}
            </div>
          </div>
        </div>
      )}
    </Page>
  );
}

function TurnBody({
  turn,
  runId,
  now,
  before,
  common,
}: {
  turn: number;
  runId: string;
  now: Read<TurnSnapshot>;
  before: Read<TurnSnapshot>;
  common: string;
}) {
  const words = useTurnWords();
  if (now.data !== undefined && !isOwnSnapshot(now.data, runId))
    return (
      <p role="status" className="mt-4">
        {words.notOwn}
      </p>
    );
  if (now.data !== undefined)
    return <Figures usage={now.data} turn={turn} before={before} loading={common} />;
  if (isMissing(now.error))
    return (
      <p role="status" className="mt-4">
        {words.notKept}
      </p>
    );
  if (now.error !== null) return <Wrong error={now.error} onAgain={() => void now.refetch()} />;
  return (
    <p role="status" className="mt-4 text-secondary">
      {common}
    </p>
  );
}

function Figures({
  usage,
  turn,
  before,
  loading,
}: {
  usage: TurnSnapshot;
  turn: number;
  before: Read<TurnSnapshot>;
  loading: string;
}) {
  const words = useTurnWords();
  const format = useFormat();
  const parts = slotsOf(usage.context_budget);
  const total = parts.reduce((sum, part) => sum + part.tokens, 0);
  const hooks = hooksOf(usage);
  const compacted = compactionOf(usage);
  const pinned = usage.pinned_state;
  return (
    <>
      {/* The table scrolls inside its own box when the text is large, so the page itself does not scroll sideways. */}
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a box that scrolls must take the focus, so that the keys can scroll it; it has no control of its own */}
      <section className="mt-4 overflow-x-auto" aria-label={words.tokens} tabIndex={0}>
        <table className="w-full text-sm">
          <caption className="mb-2 text-left font-semibold">{words.tokens}</caption>
          <thead>
            <tr className="text-left text-secondary">
              <th scope="col" className="font-normal">
                {words.part}
              </th>
              <th scope="col" className="whitespace-nowrap pl-4 text-right font-normal">
                {words.tokensOf}
              </th>
              <th scope="col" className="whitespace-nowrap pl-4 font-normal">
                {words.share}
              </th>
            </tr>
          </thead>
          <tbody>
            {parts.map((part) => (
              <tr key={part.slot}>
                <th scope="row" className="py-1 text-left font-normal">
                  {words.slot[part.slot]}
                </th>
                <td className="py-1 pl-4 text-right tabular-nums">{format.number(part.tokens)}</td>
                <td className="py-1 pl-4">
                  <div className="flex items-center gap-3">
                    <span className="block h-2 w-16 shrink-0 rounded bg-elevated sm:w-28">
                      <span
                        aria-hidden="true"
                        className="block h-2 rounded bg-amber"
                        style={{
                          width: `${Math.round(part.share * 100)}%`,
                          minWidth: part.tokens > 0 ? "2px" : "0",
                        }}
                      />
                    </span>
                    <span className="whitespace-nowrap text-right tabular-nums">
                      {format.percent(part.share)}
                    </span>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" className="pt-2 text-left font-semibold">
                {words.total}
              </th>
              <td className="pt-2 text-right font-semibold tabular-nums">{format.number(total)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </section>

      <Section title={words.hooks}>
        {hooks.length === 0 ? (
          <p>{words.noHooks}</p>
        ) : (
          <ul className="space-y-1">
            {hooks.map((hook) => (
              <li key={hook.hookId}>
                {words.hookLine(
                  oneLine(hook.event, 80),
                  words.status[hook.status as keyof typeof words.status] ??
                    oneLine(hook.status, 40),
                  format.number(hook.ms),
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={words.compaction}>
        {compacted === null ? (
          <p>{words.noCompaction}</p>
        ) : (
          <>
            <p>
              {compacted.pinnedMatch
                ? words.pinnedAll
                : words.pinnedChanged(oneLine(compacted.mismatched.join(", "), 300))}
            </p>
            <p>
              {words.shortened(
                format.number(compacted.dropped),
                format.number(compacted.summarized),
              )}
            </p>
          </>
        )}
      </Section>

      <Section title={words.changes}>
        {turn === 1 ? (
          <p>{words.firstTurn}</p>
        ) : (
          <ChangeFromBefore turn={turn} now={usage} before={before} loading={loading} />
        )}
      </Section>

      <Section title={words.where}>
        <ul className="space-y-1">
          <li>
            {pinned.git_branch === null
              ? words.noBranch
              : words.branch(oneLine(pinned.git_branch, 200))}
          </li>
          <li>
            {pinned.git_head_sha === null
              ? words.noCommit
              : words.commit(pinned.git_head_sha.slice(0, 12))}
          </li>
          <li>
            {pinned.modified_files.length === 0
              ? words.noFiles
              : words.changedFiles(oneLine(pinned.modified_files.join(", "), 600))}
          </li>
        </ul>
      </Section>
    </>
  );
}

function ChangeFromBefore({
  turn,
  now,
  before,
  loading,
}: {
  turn: number;
  now: TurnSnapshot;
  before: Read<TurnSnapshot>;
  loading: string;
}) {
  const words = useTurnWords();
  if (before.data === undefined && isMissing(before.error)) return <p>{words.beforeNotKept}</p>;
  if (before.data === undefined && before.error !== null)
    return <Wrong error={before.error} onAgain={() => void before.refetch()} />;
  if (before.data === undefined)
    return (
      <p role="status" className="text-secondary">
        {loading}
      </p>
    );
  return (
    <>
      <p className="mb-2">{words.compared(turn - 1)}</p>
      <ChangeList difference={differenceOf(before.data, now)} />
    </>
  );
}

function ChangeList({ difference }: { difference: ReturnType<typeof differenceOf> }) {
  const words = useTurnWords();
  const format = useFormat();
  const signed = (value: number) =>
    `${value > 0 ? "+" : value < 0 ? "\u2212" : ""}${format.number(Math.abs(value))}`;
  if (difference === null) return null;
  const changed = difference.slots.filter((slot) => slot.delta !== 0);
  const none =
    changed.length === 0 &&
    difference.hooks === 0 &&
    difference.filesAdded.length === 0 &&
    difference.filesGone.length === 0 &&
    !difference.commitChanged;
  if (none) return <p>{words.noChange}</p>;
  return (
    <ul className="space-y-1">
      {changed.map((slot) => (
        <li key={slot.slot}>{words.changedPart(words.slot[slot.slot], signed(slot.delta))}</li>
      ))}
      {difference.hooks !== 0 && <li>{words.hooksChanged(signed(difference.hooks))}</li>}
      {difference.filesAdded.length > 0 && (
        <li>{words.filesCame(oneLine(difference.filesAdded.join(", "), 600))}</li>
      )}
      {difference.filesGone.length > 0 && (
        <li>{words.filesWent(oneLine(difference.filesGone.join(", "), 600))}</li>
      )}
      {difference.commitChanged && <li>{words.newCommit}</li>}
    </ul>
  );
}

function RoutesList({ routes, loading }: { routes: Read<RoutePage>; loading: string }) {
  const words = useTurnWords();
  if (routes.data === undefined && routes.error !== null)
    return <Wrong error={routes.error} onAgain={() => void routes.refetch()} />;
  if (routes.data === undefined)
    return (
      <p role="status" className="text-secondary">
        {loading}
      </p>
    );
  if (routes.data.items.length === 0) return <p>{words.noRoutes}</p>;
  return (
    <ul className="space-y-1">
      {routes.data.items.map((record) => (
        <li key={record.decision.step}>
          {words.routeLine(
            String(record.decision.step),
            oneLine(record.decision.selected, 200),
            oneLine(record.decision.reason, 600),
          )}
        </li>
      ))}
    </ul>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h3 className="mb-2 text-base font-semibold">{title}</h3>
      {children}
    </section>
  );
}
