/**
 * The waterfall of one run (plan §15 "Live waterfall trace explorer"): its spans in time, drawn as bars that the keys can zoom and
 * move, with a table of the same numbers beside them. A run that still goes on says so. What was not kept is said, never shown as 0.
 */

import { type KeyboardEvent, useCallback, useEffect, useId, useMemo, useState } from "react";
import { ApiFailed } from "../../api/client.ts";
import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { isRunId, linkTo } from "../../ui/address.ts";
import { type Format, useFormat } from "../../ui/format.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, Notice } from "../../ui/parts.tsx";
import { plain } from "../../ui/text.ts";
import { useWords } from "../../words/index.ts";
import { ChooseRun } from "./choose-run.tsx";
import { MonitorLink } from "./monitor.tsx";
import { layoutOf, msOf, type Row, type Span } from "./spans.ts";
import { useWaterfallWords } from "./words.ts";

interface Trace {
  readonly items: readonly Span[];
}
interface Shown {
  readonly run: { readonly state: string };
}

const TERMINAL = ["succeeded", "failed", "cancelled", "budget_exhausted"];
const WIDTH = 1000;
const ROW = 22;
/** The smallest window that zooming reaches, in nanoseconds: a microsecond. */
const SMALLEST = 1_000;
/** How often a run that still goes on is read again, in milliseconds. */
const LIVE_MS = 2000;
/** The program of a run writes its last step when the run has ended already. So long after the end the steps are still read again. */
const LAST_STEPS_MS = 10_000;

export default function Waterfall({ rest }: PageProps) {
  const words = useWaterfallWords();
  const common = useWords();
  const [id] = rest;
  const isValid = id !== undefined && isRunId(id);
  // A run that still goes on is read again, so its spans and its state keep up with it. A while after its end it changes no more.
  const [isRunning, setRunning] = useState(false);
  const live = isRunning ? { every: LIVE_MS } : {};
  const trace = useRead<Trace>(isValid ? `/traces/${id}` : null, live);
  const run = useRead<Shown>(isValid ? `/runs/${id}` : null, live);
  // The steps of a run that is not there are none, and that is not the same as a run without measured steps.
  const isUnknown = run.error instanceof ApiFailed && run.error.status === 404;
  const isRunningNow = run.data !== undefined && !TERMINAL.includes(run.data.run.state);
  const { refetch } = trace;
  useEffect(() => {
    if (isRunningNow === isRunning) return;
    if (isRunningNow) {
      setRunning(true);
      return;
    }
    void refetch();
    const later = setTimeout(() => setRunning(false), LAST_STEPS_MS);
    return () => clearTimeout(later);
  }, [isRunningNow, isRunning, refetch]);
  return (
    <Page title={words.title} about={words.about}>
      <MonitorLink />
      {!isValid || isUnknown ? (
        <>
          {id !== undefined && <Empty sign="find" title={common.wrong.codes.ERR_NOT_FOUND ?? ""} />}
          <ChooseRun to="/history/trace" />
        </>
      ) : (
        <Loaded found={trace}>
          {({ items }) => <Shape runId={id} spans={items} isRunning={isRunningNow} />}
        </Loaded>
      )}
    </Page>
  );
}

/** Who has asked for the run, and where: each of its turns says it. Null for a run from before the turns said so. */
function cameText(
  spans: readonly Span[],
  { asked, places }: ReturnType<typeof useWaterfallWords>,
): string | null {
  for (const { attributes } of spans) {
    const { origin_id, surface } = (attributes ?? {}) as Partial<Record<string, unknown>>;
    if (typeof origin_id !== "string" || typeof surface !== "string") continue;
    const who = asked[origin_id];
    if (who === undefined) return null;
    // A job and a trial have a surface of their own too, and it says nothing to a person.
    const place = origin_id === "user" ? places[surface] : undefined;
    return place === undefined ? `${who}.` : `${who}, ${place}.`;
  }
  return null;
}

/** Milliseconds in the language of the page. A step that was measured is never written as 0. */
const timeOf = (nanoseconds: number, format: Format): string =>
  nanoseconds > 0 && nanoseconds < 50_000
    ? `< ${format.number(0.1)}`
    : format.number(Number(msOf(nanoseconds)));

/** Of a longer run the first steps are drawn: with more of them the page would not answer the keys at once any more. */
const MOST_DRAWN = 5_000;

function Shape({
  runId,
  spans: all,
  isRunning,
}: {
  runId: string;
  spans: readonly Span[];
  isRunning: boolean;
}) {
  const words = useWaterfallWords();
  const format = useFormat();
  const spans = useMemo(() => all.slice(0, MOST_DRAWN), [all]);
  const layout = useMemo(() => layoutOf(spans), [spans]);
  const names = useMemo(
    () => new Map(spans.map((span) => [span.span_id, span.name] as const)),
    [spans],
  );
  // The span that a person looks into: its row is open, and its bar is marked.
  const [open, setOpen] = useState<string | null>(null);
  const rowId = useId();
  const lookInto = useCallback(
    (spanId: string) => {
      setOpen(spanId);
      const row = document.getElementById(`${rowId}${spanId}`);
      row?.scrollIntoView({ block: "center" });
      row?.querySelector("summary")?.focus({ preventScroll: true });
    },
    [rowId],
  );
  const [zoom, setZoom] = useState<{ from: number; to: number } | null>(null);
  // The table is a box of its own that scrolls: it has a name and takes the focus, and says so when there is more to see.
  const [box, setBox] = useState<HTMLElement | null>(null);
  const more = useOverflowing(box);
  const sideways = useId();
  const came = useMemo(() => cameText(all, words), [all, words]);
  if (spans.length === 0)
    return (
      <Empty sign="history" title={words.none}>
        <p>{words.noneAbout}</p>
      </Empty>
    );
  const view = zoom ?? { from: 0, to: layout.total };
  const shown = layout.rows.filter((row) => row.to >= view.from && row.from <= view.to);
  const move = (factor: number) => {
    const span = view.to - view.from;
    const next = Math.max(SMALLEST, Math.min(layout.total, span * factor));
    const middle = view.from + span / 2;
    const from = Math.max(0, Math.min(layout.total - next, middle - next / 2));
    setZoom(next >= layout.total ? null : { from, to: from + next });
  };
  const pan = (direction: -1 | 1) => {
    const span = view.to - view.from;
    const from = Math.max(0, Math.min(layout.total - span, view.from + direction * span * 0.2));
    setZoom({ from, to: from + span });
  };
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "+" || event.key === "=") move(0.5);
    else if (event.key === "-") move(2);
    else if (event.key === "0") setZoom(null);
    else if (event.key === "ArrowLeft") pan(-1);
    else if (event.key === "ArrowRight") pan(1);
    else return;
    event.preventDefault();
  };
  return (
    <>
      {isRunning && <Notice tone="warn" sign="clock" title={words.running} className="mb-4" />}
      {came !== null && <p className="mb-4 text-secondary">{came}</p>}
      {layout.gaps > 0 && <p className="mb-4 text-sm text-secondary">{words.gaps(layout.gaps)}</p>}
      <Part title={words.bars}>
        <p className="mb-3 text-sm text-secondary">
          {all.length > spans.length
            ? words.first(format.number(spans.length), format.number(all.length))
            : words.total(timeOf(layout.total, format))}{" "}
          {words.look}
        </p>
        <div
          role="toolbar"
          aria-label={words.figure}
          onKeyDown={onKey}
          className="mb-3 flex flex-wrap gap-2"
        >
          <Button isSmall onClick={() => move(0.5)}>
            {words.zoomIn}
          </Button>
          <Button isSmall onClick={() => move(2)}>
            {words.zoomOut}
          </Button>
          <Button isSmall onClick={() => pan(-1)}>
            {words.left}
          </Button>
          <Button isSmall onClick={() => pan(1)}>
            {words.right}
          </Button>
          <Button isSmall onClick={() => setZoom(null)}>
            {words.showAll}
          </Button>
        </div>
        <div className="rounded-md border border-control p-2">
          <svg
            viewBox={`0 0 ${WIDTH} ${layout.slots * ROW}`}
            className="block h-auto w-full"
            aria-hidden="true"
            focusable="false"
          >
            {shown.map((row) => (
              <Bar
                key={row.span.span_id}
                row={row}
                view={view}
                isOpen={row.span.span_id === open}
                onOpen={lookInto}
              />
            ))}
          </svg>
        </div>
      </Part>
      <Part title={words.column.name}>
        {more && (
          <p id={sideways} className="mb-2 text-sm text-secondary">
            {words.sideways}
          </p>
        )}
        <section
          ref={setBox}
          className="overflow-x-auto"
          aria-label={words.table}
          aria-describedby={more ? sideways : undefined}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a box that scrolls must take the focus, so that the keys can scroll it; it has no control of its own
          tabIndex={0}
        >
          <table className="w-full min-w-[40rem] border-collapse text-start text-sm">
            <thead>
              <tr className="border-b border-control text-start text-secondary">
                <th scope="col" className="py-2 pe-3 text-start">
                  {words.column.name}
                </th>
                <th scope="col" className="py-2 pe-3 text-start">
                  {words.column.start}
                </th>
                <th scope="col" className="py-2 pe-3 text-start">
                  {words.column.length}
                </th>
                <th scope="col" className="py-2 pe-3 text-start">
                  {words.column.status}
                </th>
                <th scope="col" className="py-2 text-start">
                  {words.column.parent}
                </th>
              </tr>
            </thead>
            <tbody>
              {layout.rows.map((row) => (
                <TableRow
                  key={row.span.span_id}
                  id={`${rowId}${row.span.span_id}`}
                  row={row}
                  runId={runId}
                  isOpen={row.span.span_id === open}
                  onOpen={setOpen}
                  parentName={names.get(row.span.parent_span_id ?? "")}
                />
              ))}
            </tbody>
          </table>
        </section>
      </Part>
    </>
  );
}

/** True while the table is wider than its box, so that more of it lies to the side. */
function useOverflowing(box: HTMLElement | null): boolean {
  const [more, setMore] = useState(false);
  useEffect(() => {
    if (box === null) return;
    const measure = () => setMore(box.scrollWidth > box.clientWidth);
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(box);
    for (const child of box.children) watcher.observe(child);
    return () => watcher.disconnect();
  }, [box]);
  return more;
}

/** The picture is for the eye and the pointer. The keys and a screen reader open the same span in the table. */
function Bar({
  row,
  view,
  isOpen,
  onOpen,
}: {
  row: Row;
  view: { from: number; to: number };
  isOpen: boolean;
  onOpen: (spanId: string) => void;
}) {
  const span = Math.max(1, view.to - view.from);
  const x = ((row.from - view.from) / span) * WIDTH;
  const width = Math.max(2, ((row.to - row.from) / span) * WIDTH);
  const isError = row.span.status === "ERROR";
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the picture is hidden from the keys and from a screen reader, and the table has the same step for them
    <rect
      onClick={() => onOpen(row.span.span_id)}
      x={x}
      y={row.slot * ROW + 3}
      width={width}
      height={ROW - 6}
      rx={3}
      className={`cursor-pointer ${isError ? "fill-fail" : row.isGap ? "fill-control" : "fill-amber"} ${isOpen ? "stroke-primary stroke-2 [vector-effect:non-scaling-stroke]" : ""}`}
      strokeDasharray={row.isGap ? "4 3" : undefined}
    />
  );
}

/** A step keeps numbers and no words (plan §15). What a tool was asked and answered, and what a turn had in it, stand on the pages of the run. */
function Further({ runId, span: { name, attributes } }: { runId: string; span: Span }) {
  const { further } = useWaterfallWords();
  const { turn_index: turn } = (attributes ?? {}) as Partial<Record<string, unknown>>;
  const link = "inline-block min-h-6 underline";
  return (
    <p className="mt-1 flex flex-wrap gap-x-4">
      {name === "harness.tool.exec" && (
        <a {...linkTo(`/runs/${runId}`)} className={link}>
          {further.call}
        </a>
      )}
      {typeof turn === "number" && turn > 0 && (
        <a {...linkTo(`/history/run/${runId}#turn=${turn}`)} className={link}>
          {further.turn(turn)}
        </a>
      )}
    </p>
  );
}

function TableRow({
  id,
  runId,
  row,
  parentName,
  isOpen,
  onOpen,
}: {
  id: string;
  runId: string;
  row: Row;
  parentName: string | undefined;
  isOpen: boolean;
  onOpen: (spanId: string | null) => void;
}) {
  const words = useWaterfallWords();
  const format = useFormat();
  const { span_id } = row.span;
  return (
    <tr id={id} className="border-b border-control align-top">
      <th scope="row" className="py-2 pe-3 text-start font-normal">
        <span style={{ paddingInlineStart: `${row.depth * 1}rem` }}>{plain(row.span.name)}</span>
        <details
          className="mt-1"
          open={isOpen}
          onToggle={({ currentTarget: { open } }) => {
            if (open !== isOpen) onOpen(open ? span_id : null);
          }}
        >
          <summary className="cursor-pointer text-secondary">{words.attributes}</summary>
          {isOpen && (
            <>
              <pre className="mt-1 max-w-prose overflow-x-auto whitespace-pre-wrap text-xs wrap-anywhere">
                {plain(JSON.stringify(row.span.attributes, null, 2))}
              </pre>
              <Further runId={runId} span={row.span} />
            </>
          )}
        </details>
      </th>
      <td className="py-2 pe-3 tabular-nums">{timeOf(row.from, format)}</td>
      <td className="py-2 pe-3 tabular-nums">{timeOf(row.to - row.from, format)}</td>
      <td className="py-2 pe-3">{row.span.status}</td>
      <td className="py-2">
        {row.isGap ? words.gap : parentName === undefined ? words.noGap : plain(parentName)}
      </td>
    </tr>
  );
}
