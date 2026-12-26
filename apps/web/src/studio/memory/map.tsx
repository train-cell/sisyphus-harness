/**
 * The map of the notes of one project (plan §14). Each note is a point in the column of its layer, and a line joins two notes that
 * belong together (made from, corrects, same question). The canvas moves and zooms with the pointer, the buttons and the keys; the table
 * under it is the same map in words, and every note can be chosen from it.
 */
import type { MethodResults } from "@harness/protocol";
import {
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRead } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, Fact, Facts, Notice } from "../../ui/parts.tsx";
import { Table } from "../../ui/table.tsx";
import { exposedName } from "../../ui/text.ts";
import { NoteText, useNote } from "./note-text.tsx";
import { useMemoryWords } from "./words.ts";

type Graph = MethodResults["memory.graph"];
type Node = Graph["nodes"][number];
type Edge = Graph["edges"][number];

/** The layers, in the order of their columns. */
const LAYERS: readonly string[] = ["working", "episodic", "semantic", "procedural"];
/** The most notes the program gives in one answer. */
const LIMIT = 2000;
const COLUMN = 220;
const ROW = 14;
const PAD = 24;
/** Room above the first row of notes, for the names of the columns. */
const TOP = 44;
const RADIUS = 5;
const HEIGHT = 420;
const STEP = 40;

/** Where each note stands, in the coordinates of the map (not of the screen). */
interface Placed {
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly width: number;
  readonly height: number;
  readonly at: ReadonlyMap<string, number>;
  readonly links: Uint32Array;
}

/** A column for each layer and a row for each note, in the order the program gives: no force, no randomness. */
export function placeOf(nodes: readonly Node[], edges: readonly Edge[]): Placed {
  const count = LAYERS.map(() => 0);
  const x = new Float64Array(nodes.length);
  const y = new Float64Array(nodes.length);
  const at = new Map<string, number>();
  nodes.forEach((node, i) => {
    const column = Math.max(0, LAYERS.indexOf(node.layer));
    x[i] = PAD + column * COLUMN;
    y[i] = TOP + (count[column] ?? 0) * ROW;
    count[column] = (count[column] ?? 0) + 1;
    at.set(node.note_id, i);
  });
  const links = new Uint32Array(nodes.length);
  for (const edge of edges) {
    const a = at.get(edge.from);
    const b = at.get(edge.to);
    if (a !== undefined) links[a] = (links[a] ?? 0) + 1;
    if (b !== undefined) links[b] = (links[b] ?? 0) + 1;
  }
  const tallest = Math.max(0, ...count);
  return {
    x,
    y,
    width: PAD * 2 + COLUMN * (LAYERS.length - 1),
    height: TOP + PAD + tallest * ROW,
    at,
    links,
  };
}

/** The scale that shows the whole width, but not so small that the dots cannot be seen: a narrow window pans instead. */
export function openingScale(width: number, contentWidth: number): number {
  return Math.min(1, Math.max(0.6, width / contentWidth));
}

interface View {
  scale: number;
  x: number;
  y: number;
}

/** The colours of the map, read from the tokens of the theme, so that dark and light keep their own. */
function inkOf(element: Element) {
  const style = getComputedStyle(element);
  const ink = (name: string) => style.getPropertyValue(name).trim() || "currentColor";
  return {
    line: ink("--color-subtle"),
    label: ink("--color-muted"),
    dot: ink("--color-secondary"),
    pinned: ink("--color-amber"),
    waits: ink("--color-warn"),
    chosen: ink("--color-primary"),
  };
}

function paintOf(
  canvas: HTMLCanvasElement,
  graph: Graph,
  placed: Placed,
  view: View,
  chosen: number | null,
  labels: readonly string[],
): void {
  const context = canvas.getContext("2d");
  if (context === null) return;
  const ratio = window.devicePixelRatio || 1;
  const ink = inkOf(canvas);
  const width = canvas.clientWidth;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, HEIGHT);
  context.setTransform(
    ratio * view.scale,
    0,
    0,
    ratio * view.scale,
    ratio * view.x,
    ratio * view.y,
  );
  context.strokeStyle = ink.line;
  context.lineWidth = 1 / view.scale;
  context.beginPath();
  for (const edge of graph.edges) {
    const a = placed.at.get(edge.from);
    const b = placed.at.get(edge.to);
    if (a === undefined || b === undefined) continue;
    context.moveTo(placed.x[a] ?? 0, placed.y[a] ?? 0);
    context.lineTo(placed.x[b] ?? 0, placed.y[b] ?? 0);
  }
  context.stroke();
  // Three passes, one colour each, so that a note is drawn in the colour it has.
  const passes: [string, (node: Node) => boolean][] = [
    [ink.waits, (node) => node.probation],
    [ink.pinned, (node) => node.pinned && !node.probation],
    [ink.dot, (node) => !node.pinned && !node.probation],
  ];
  for (const [colour, takes] of passes) {
    context.fillStyle = colour;
    context.beginPath();
    graph.nodes.forEach((node, i) => {
      if (!takes(node)) return;
      context.moveTo((placed.x[i] ?? 0) + RADIUS, placed.y[i] ?? 0);
      context.arc(placed.x[i] ?? 0, placed.y[i] ?? 0, RADIUS, 0, Math.PI * 2);
    });
    context.fill();
  }
  // The name of each column, at the size of the screen whatever the zoom: the table has the same words for the screen reader.
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.fillStyle = ink.label;
  context.font = `12px ${getComputedStyle(canvas).fontFamily}`;
  labels.forEach((label, column) => {
    context.fillText(label, view.x + (PAD + column * COLUMN) * view.scale, 22);
  });
  if (chosen !== null) {
    context.setTransform(
      ratio * view.scale,
      0,
      0,
      ratio * view.scale,
      ratio * view.x,
      ratio * view.y,
    );
    context.strokeStyle = ink.chosen;
    context.lineWidth = 2 / view.scale;
    context.beginPath();
    context.arc(placed.x[chosen] ?? 0, placed.y[chosen] ?? 0, RADIUS * 2.5, 0, Math.PI * 2);
    context.stroke();
  }
}

function MapCanvas({
  projectId,
  graph,
  placed,
  arrived,
  chosen,
  onChoose,
}: {
  projectId: string;
  graph: Graph;
  placed: Placed;
  /** When the answer came: the first draw is timed from here, layout included. */
  arrived: number;
  chosen: number | null;
  onChoose: (index: number | null) => void;
}) {
  const words = useMemoryWords();
  const labels = useMemo(
    () =>
      LAYERS.map(
        (layer) => (words.map.columns as Readonly<Record<string, string>>)[layer] ?? layer,
      ),
    [words],
  );
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<View>({ scale: 1, x: 0, y: 0 });
  const frame = useRef<number | null>(null);
  const drawn = useRef(false);
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const chosenNow = useRef(chosen);
  chosenNow.current = chosen;

  const paint = useCallback(() => {
    const element = canvas.current;
    if (element === null) return;
    paintOf(element, graph, placed, view.current, chosenNow.current, labels);
    element.dataset.zoom = view.current.scale.toFixed(2);
    if (!drawn.current) {
      drawn.current = true;
      // From the answer to the first picture, for the measures of the page. It is not shown to the person.
      element.dataset.firstDrawMs = String(Math.round(performance.now() - arrived));
    }
  }, [graph, placed, arrived, labels]);

  const schedule = useCallback(() => {
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      paint();
    });
  }, [paint]);

  // The first picture is drawn at once, when the canvas knows its width.
  useEffect(() => {
    const element = canvas.current;
    if (element === null) return;
    const fit = () => {
      const ratio = window.devicePixelRatio || 1;
      element.width = Math.round(element.clientWidth * ratio);
      element.height = Math.round(HEIGHT * ratio);
      view.current.scale = openingScale(element.clientWidth, placed.width);
      schedule();
    };
    fit();
    window.addEventListener("resize", fit);
    return () => {
      window.removeEventListener("resize", fit);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    };
  }, [placed, schedule]);

  // A note chosen anywhere is ringed on the map at once.
  useEffect(() => {
    chosenNow.current = chosen;
    schedule();
  }, [chosen, schedule]);

  // The wheel zooms around the pointer. It is not passive, so that the page does not scroll with the map.
  useEffect(() => {
    const element = canvas.current;
    if (element === null) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      zoomAt(Math.exp(-event.deltaY * 0.0015), event.clientX - rect.left, event.clientY - rect.top);
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  });

  const zoomAt = (factor: number, cx: number, cy: number) => {
    const next = Math.min(8, Math.max(0.2, view.current.scale * factor));
    const ratio = next / view.current.scale;
    view.current = {
      scale: next,
      x: cx - (cx - view.current.x) * ratio,
      y: cy - (cy - view.current.y) * ratio,
    };
    schedule();
  };
  const zoomCentre = (factor: number) => {
    const element = canvas.current;
    if (element === null) return;
    zoomAt(factor, element.clientWidth / 2, HEIGHT / 2);
  };
  const showAll = () => {
    const element = canvas.current;
    if (element === null) return;
    view.current = { scale: openingScale(element.clientWidth, placed.width), x: 0, y: 0 };
    schedule();
  };
  const pan = (dx: number, dy: number) => {
    view.current = { ...view.current, x: view.current.x + dx, y: view.current.y + dy };
    schedule();
  };

  const pick = (event: PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const wx = (event.clientX - rect.left - view.current.x) / view.current.scale;
    const wy = (event.clientY - rect.top - view.current.y) / view.current.scale;
    const reach = 8 / view.current.scale;
    let best: number | null = null;
    let bestDistance = reach * reach;
    graph.nodes.forEach((_, i) => {
      const dx = (placed.x[i] ?? 0) - wx;
      const dy = (placed.y[i] ?? 0) - wy;
      const distance = dx * dx + dy * dy;
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = i;
      }
    });
    onChoose(best);
  };

  const onKey = (event: KeyboardEvent<HTMLCanvasElement>) => {
    const keys: Record<string, () => void> = {
      ArrowLeft: () => pan(STEP, 0),
      ArrowRight: () => pan(-STEP, 0),
      ArrowUp: () => pan(0, STEP),
      ArrowDown: () => pan(0, -STEP),
      "+": () => zoomCentre(1.25),
      "=": () => zoomCentre(1.25),
      "-": () => zoomCentre(0.8),
      "0": showAll,
      Escape: () => onChoose(null),
    };
    const act = keys[event.key];
    if (act === undefined) return;
    event.preventDefault();
    act();
  };

  const chosenNode = chosen === null ? undefined : graph.nodes[chosen];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button isSmall onClick={() => zoomCentre(1.25)}>
          {words.map.zoomIn}
        </Button>
        <Button isSmall onClick={() => zoomCentre(0.8)}>
          {words.map.zoomOut}
        </Button>
        <Button isSmall onClick={showAll}>
          {words.map.all}
        </Button>
      </div>
      <canvas
        ref={canvas}
        role="img"
        tabIndex={0}
        aria-label={words.map.canvas(graph.nodes.length)}
        data-project={projectId}
        className="block w-full touch-none rounded-md border border-subtle bg-surface focus-visible:outline-2 focus-visible:outline-offset-2"
        style={{ height: HEIGHT }}
        onPointerDown={(event) => {
          drag.current = { x: event.clientX, y: event.clientY, moved: false };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (start === null) return;
          const dx = event.clientX - start.x;
          const dy = event.clientY - start.y;
          if (!start.moved && Math.hypot(dx, dy) < 4) return;
          start.moved = true;
          drag.current = { x: event.clientX, y: event.clientY, moved: true };
          pan(dx, dy);
        }}
        onPointerUp={(event) => {
          const start = drag.current;
          drag.current = null;
          if (start !== null && !start.moved) pick(event);
        }}
        onKeyDown={onKey}
      />
      {chosenNode !== undefined && chosen !== null && (
        <Part title={words.map.chosen}>
          <article className="space-y-3 rounded-md border border-strong bg-surface p-4">
            <h3 className="font-semibold">{exposedName(chosenNode.title)}</h3>
            <Facts>
              <Fact name={words.map.layer}>
                {words.layers[chosenNode.layer] ?? chosenNode.layer}
              </Fact>
              <Fact name={words.source}>
                <code className="break-all">{exposedName(chosenNode.rel_path)}</code>
              </Fact>
              <Fact name={words.map.links}>{String(placed.links[chosen] ?? 0)}</Fact>
              <Fact name={words.map.waits}>
                {chosenNode.probation ? words.map.yes : words.map.no}
              </Fact>
              <Fact name={words.map.pinned}>
                {chosenNode.pinned ? words.map.yes : words.map.no}
              </Fact>
            </Facts>
            <NoteAt projectId={projectId} path={chosenNode.rel_path} />
          </article>
        </Part>
      )}
      {chosenNode === undefined && <p className="text-secondary">{words.map.chooseHint}</p>}
    </div>
  );
}

const NoteAt = ({ projectId, path }: { projectId: string; path: string }) => (
  <NoteText found={useNote(projectId, path)} />
);

function Galaxy({ projectId, graph }: { projectId: string; graph: Graph }) {
  const words = useMemoryWords();
  // Kept by its ID: when the map is read again, another note can stand at the same place of the list.
  const [chosenId, setChosenId] = useState<string | null>(null);
  const arrived = useState(() => performance.now())[0];
  const placed = useMemo(() => placeOf(graph.nodes, graph.edges), [graph]);
  const chosen = chosenId === null ? null : (placed.at.get(chosenId) ?? null);
  const setChosen = (index: number | null) =>
    setChosenId(index === null ? null : (graph.nodes[index]?.note_id ?? null));
  const rows = useMemo(
    () =>
      graph.nodes.map((node, index) => ({
        node,
        index,
        links: placed.links[index] ?? 0,
      })),
    [graph, placed],
  );
  if (graph.nodes.length === 0) {
    return (
      <Empty sign="find" title={words.map.empty}>
        <p>{words.map.emptyAbout}</p>
      </Empty>
    );
  }
  return (
    <div className="space-y-6">
      <p className="text-secondary">{words.map.shown(graph.nodes.length)}</p>
      {(graph.left_out > 0 || graph.edges_left_out > 0) && (
        <Notice
          tone="quiet"
          sign="dot"
          title={words.map.leftOut(graph.left_out, graph.edges_left_out)}
        />
      )}
      <MapCanvas
        projectId={projectId}
        graph={graph}
        placed={placed}
        arrived={arrived}
        chosen={chosen}
        onChoose={setChosen}
      />
      <Table
        caption={words.map.table}
        keyOf={(row) => row.node.note_id}
        rows={rows}
        columns={[
          {
            name: words.map.note,
            show: (row) => (
              <Button
                isSmall
                aria-pressed={chosen === row.index}
                onClick={() => setChosen(row.index)}
              >
                {exposedName(row.node.title)}
              </Button>
            ),
          },
          { name: words.map.layer, show: (row) => words.layers[row.node.layer] ?? row.node.layer },
          {
            name: words.source,
            show: (row) => <code className="break-all">{exposedName(row.node.rel_path)}</code>,
          },
          { name: words.map.links, show: (row) => String(row.links), isNumber: true },
          {
            name: words.map.waits,
            show: (row) => (row.node.probation ? words.map.yes : words.map.no),
          },
          {
            name: words.map.pinned,
            show: (row) => (row.node.pinned ? words.map.yes : words.map.no),
          },
        ]}
      />
    </div>
  );
}

export default function MemoryMap(_: PageProps) {
  const words = useMemoryWords();
  const { project } = useSigned();
  const projectId = project?.id ?? null;
  const graph = useRead<Graph>(
    projectId === null
      ? null
      : `/memory/galaxy?${new URLSearchParams({ project_id: projectId, limit: String(LIMIT) })}`,
  );
  return (
    <Page title={words.map.title} about={words.map.about}>
      {projectId === null && <Notice tone="quiet" sign="dot" title={words.noProject} />}
      {projectId !== null && (
        <Loaded found={graph}>{(view) => <Galaxy projectId={projectId} graph={view} />}</Loaded>
      )}
    </Page>
  );
}
