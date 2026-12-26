/**
 * The waterfall of one run (plan §15 "Live waterfall trace explorer"): its spans in time, drawn as bars that the keys can zoom and
 * move, with a table of the same numbers beside them. A run that still goes on says so. What was not kept is said, never shown as 0.
 */

import { type KeyboardEvent, useEffect, useId, useState } from "react";
import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { isRunId } from "../../ui/address.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, Notice } from "../../ui/parts.tsx";
import { plain } from "../../ui/text.ts";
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

export default function Waterfall({ rest }: PageProps) {
  const words = useWaterfallWords();
  const [id] = rest;
  const isValid = id !== undefined && isRunId(id);
  // A run that still goes on is read again, so its spans and its state keep up with it.
  const trace = useRead<Trace>(isValid ? `/traces/${id}` : null, { every: LIVE_MS });
  const run = useRead<Shown>(isValid ? `/runs/${id}` : null, { every: LIVE_MS });
  return (
    <Page title={words.title} about={words.about}>
      <MonitorLink />
      {!isValid ? (
        <Empty sign="history" title={words.none}>
          <p>{words.noneAbout}</p>
        </Empty>
      ) : (
        <Loaded found={trace}>
          {({ items }) => (
            <Shape
              spans={items}
              isRunning={run.data !== undefined && !TERMINAL.includes(run.data.run.state)}
            />
          )}
        </Loaded>
      )}
    </Page>
  );
}

function Shape({ spans, isRunning }: { spans: readonly Span[]; isRunning: boolean }) {
  const words = useWaterfallWords();
  const layout = layoutOf(spans);
  const names = new Map(spans.map((span) => [span.span_id, span.name] as const));
  const [zoom, setZoom] = useState<{ from: number; to: number } | null>(null);
  // The table is a box of its own that scrolls: it has a name and takes the focus, and says so when there is more to see.
  const [box, setBox] = useState<HTMLElement | null>(null);
  const more = useOverflowing(box);
  const sideways = useId();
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
      {layout.gaps > 0 && <p className="mb-4 text-sm text-secondary">{words.gaps(layout.gaps)}</p>}
      <Part title={words.bars}>
        <p className="mb-3 text-sm text-secondary">{words.total(msOf(layout.total))}</p>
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
              <Bar key={row.span.span_id} row={row} view={view} />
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
                  row={row}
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

function Bar({ row, view }: { row: Row; view: { from: number; to: number } }) {
  const span = Math.max(1, view.to - view.from);
  const x = ((row.from - view.from) / span) * WIDTH;
  const width = Math.max(2, ((row.to - row.from) / span) * WIDTH);
  const isError = row.span.status === "ERROR";
  return (
    <rect
      x={x}
      y={row.slot * ROW + 3}
      width={width}
      height={ROW - 6}
      rx={3}
      className={isError ? "fill-fail" : row.isGap ? "fill-control" : "fill-amber"}
      strokeDasharray={row.isGap ? "4 3" : undefined}
    />
  );
}

function TableRow({ row, parentName }: { row: Row; parentName: string | undefined }) {
  const words = useWaterfallWords();
  return (
    <tr className="border-b border-control align-top">
      <th scope="row" className="py-2 pe-3 text-start font-normal">
        <span style={{ paddingInlineStart: `${row.depth * 1}rem` }}>{plain(row.span.name)}</span>
        <details className="mt-1">
          <summary className="cursor-pointer text-secondary">{words.attributes}</summary>
          <pre className="mt-1 max-w-prose overflow-x-auto whitespace-pre-wrap text-xs">
            {JSON.stringify(row.span.attributes, null, 2)}
          </pre>
        </details>
      </th>
      <td className="py-2 pe-3 tabular-nums">{msOf(row.from)}</td>
      <td className="py-2 pe-3 tabular-nums">{msOf(row.to - row.from)}</td>
      <td className="py-2 pe-3">{row.span.status}</td>
      <td className="py-2">
        {row.isGap ? words.gap : parentName === undefined ? words.noGap : plain(parentName)}
      </td>
    </tr>
  );
}
