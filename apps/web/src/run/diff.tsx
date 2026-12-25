/** The lines of one changed file, in one column or in two. The number of a line is the way to a comment on it. */
import type { DiffLine } from "@harness/bff/wire";
import { Fragment, useMemo, useRef } from "react";
import { Code } from "../preview/code.tsx";
import { type Pieces, useColors, useSeen } from "../preview/colors.ts";
import type { Place } from "../preview/comments.ts";
import { LineComments, LineNumber, onLineKeys, useOpenLine, useStill } from "../preview/lines.tsx";
import { exposedInText } from "../ui/text.ts";
import { useWords } from "../words/index.ts";
import { pairsOf } from "./diff-rows.ts";

const COLORS: Readonly<Record<DiffLine["sign"], string>> = {
  "+": "bg-pass/12",
  "-": "bg-fail/12",
  " ": "",
  "~": "text-muted",
};

interface DiffProps {
  readonly path: string;
  readonly name: string;
  readonly lines: readonly DiffLine[];
  readonly isSplit: boolean;
}

type OpenLine = ReturnType<typeof useOpenLine>;

const isRemoved = ({ sign }: DiffLine): boolean => sign === "-";
/** A line that was taken out has only the number that it had. */
const numberOf = (line: DiffLine): number | null => (isRemoved(line) ? line.old : line.now);

/** A line as a person sees it: what nobody would see could still be read by a compiler, so it is written out. */
const shownOf = ({ sign, text }: DiffLine): string => (sign === "~" ? "" : exposedInText(text));

/**
 * The colors of a diff. The text before and the text now are two texts, and each one is read alone, with an empty line where the diff leaves
 * something out.
 */
function useDiffColors(
  path: string,
  lines: readonly DiffLine[],
  isSeen: boolean,
): (line: DiffLine) => Pieces | undefined {
  const sides = useMemo(() => {
    const side = (other: "+" | "-") => lines.filter(({ sign }) => sign !== other);
    const [before, now] = [side("+"), side("-")];
    return { before, now, textBefore: before.map(shownOf), textNow: now.map(shownOf) };
  }, [lines]);
  const before = useColors(path, sides.textBefore, isSeen);
  const now = useColors(path, sides.textNow, isSeen);
  const found = useMemo(() => {
    const all = new Map<DiffLine, Pieces>();
    const put = (side: readonly DiffLine[], colors: readonly Pieces[] | null) => {
      for (const [at, line] of side.entries()) {
        const pieces = colors?.[at];
        if (pieces !== undefined) all.set(line, pieces);
      }
    };
    put(sides.before, before);
    put(sides.now, now);
    return all;
  }, [sides, before, now]);
  return (line) => found.get(line);
}

export function Diff({ path, name, isSplit, ...given }: DiffProps) {
  const words = useWords();
  const table = useRef<HTMLTableElement>(null);
  const open = useOpenLine();
  const lines = useStill(given.lines, open.isAny);
  const colorsOf = useDiffColors(path, lines, useSeen(table));
  const pairs = useMemo(() => (isSplit ? pairsOf(lines) : []), [isSplit, lines]);
  const first = lines.find(({ sign }) => sign !== "~") ?? null;
  const placeOf = (line: DiffLine): Place => ({
    ...{ path, line: numberOf(line) ?? 0, isBefore: isRemoved(line), quote: line.text },
  });
  const comments = (line: DiffLine | null) =>
    line !== null && (
      <LineComments
        place={placeOf(line)}
        columns={isSplit ? 4 : 3}
        isOpen={open.isOpen(numberOf(line), isRemoved(line))}
        onClose={open.close}
      />
    );
  const mark = (line: DiffLine) => <Mark line={line} isFirst={line === first} open={open} />;

  return (
    <table
      ref={table}
      onKeyDown={onLineKeys}
      className={`w-full border-collapse font-mono text-sm ${isSplit ? "table-fixed" : ""}`}
    >
      <caption className="sr-only">{name}</caption>
      {isSplit && (
        <colgroup>
          <col className="w-12" />
          <col />
          <col className="w-12" />
          <col />
        </colgroup>
      )}
      <thead className="sr-only">
        <tr>
          <th scope="col">{words.changes.line} −</th>
          {isSplit && <th scope="col">{words.changes.before}</th>}
          <th scope="col">{words.changes.line} +</th>
          <th scope="col">{isSplit ? words.changes.now : words.changes.title}</th>
        </tr>
      </thead>
      <tbody>
        {isSplit
          ? pairs.map(({ before, now }, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a line of a diff has no name but its place
              <Fragment key={at}>
                {now?.sign === "~" ? (
                  <Gap columns={4} />
                ) : (
                  <tr className="align-top">
                    <Side line={before} isBefore mark={mark} colorsOf={colorsOf} />
                    <Side line={now} isBefore={false} mark={mark} colorsOf={colorsOf} />
                  </tr>
                )}
                {before !== now && comments(before)}
                {comments(now)}
              </Fragment>
            ))
          : lines.map((line, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a line of a diff has no name but its place
              <Fragment key={at}>
                {line.sign === "~" ? (
                  <Gap columns={3} />
                ) : (
                  <tr className={COLORS[line.sign]}>
                    <td className="w-px px-1 text-end text-muted tabular-nums select-none">
                      {isRemoved(line) ? mark(line) : line.old}
                    </td>
                    <td className="w-px pe-1 text-end text-muted tabular-nums select-none">
                      {isRemoved(line) ? null : mark(line)}
                    </td>
                    <td className="pe-3 whitespace-pre">
                      <Text line={line} pieces={colorsOf(line)} />
                    </td>
                  </tr>
                )}
                {comments(line)}
              </Fragment>
            ))}
      </tbody>
    </table>
  );
}

function Mark({ line, isFirst, open }: { line: DiffLine; isFirst: boolean; open: OpenLine }) {
  const [number, isBefore] = [numberOf(line), isRemoved(line)];
  return (
    <LineNumber
      line={number}
      isBefore={isBefore}
      isFirst={isFirst}
      isOpen={open.isOpen(number, isBefore)}
      onOpen={() => open.toggle(number, isBefore)}
    />
  );
}

function Side({
  line,
  isBefore,
  mark,
  colorsOf,
}: {
  line: DiffLine | null;
  isBefore: boolean;
  mark: (line: DiffLine) => React.ReactNode;
  colorsOf: (line: DiffLine) => Pieces | undefined;
}) {
  if (line === null)
    return (
      <>
        <td className="bg-elevated" />
        <td className="bg-elevated" />
      </>
    );
  // An equal line stands on both sides, and a comment on it is one on the line as it is now.
  const isMarked = !isBefore || isRemoved(line);
  return (
    <>
      <td
        className={`px-1 text-end text-muted tabular-nums select-none ${isBefore ? "" : "border-s border-subtle"} ${COLORS[line.sign]}`}
      >
        {isMarked ? mark(line) : line.old}
      </td>
      <td className={`pe-3 whitespace-pre-wrap [overflow-wrap:anywhere] ${COLORS[line.sign]}`}>
        <Text line={line} pieces={colorsOf(line)} />
      </td>
    </>
  );
}

function Gap({ columns }: { columns: number }) {
  const words = useWords();
  return (
    <tr className="bg-elevated text-muted">
      <td colSpan={columns} className="px-3 py-1 font-sans">
        ⋯ {words.changes.left}
      </td>
    </tr>
  );
}

function Text({ line, pieces }: { line: DiffLine; pieces: Pieces | undefined }) {
  const words = useWords();
  const { sign } = line;
  return (
    <>
      <span aria-hidden="true" className="inline-block w-4 select-none">
        {sign === "-" ? "−" : sign}
      </span>
      {sign !== " " && (
        <span className="sr-only">
          {sign === "+" ? words.changes.added : words.changes.removed}:{" "}
        </span>
      )}
      <Code text={shownOf(line)} pieces={pieces} />
    </>
  );
}
