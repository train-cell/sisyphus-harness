/** A text with the number of each line, which is the way to a comment on it. */
import { Fragment, useMemo, useRef, useState } from "react";
import { Box, Button } from "../ui/parts.tsx";
import { exposedInText } from "../ui/text.ts";
import { useWords } from "../words/index.ts";
import { Code } from "./code.tsx";
import { useColors, useSeen } from "./colors.ts";
import { LineComments, LineNumber, onLineKeys, useOpenLine, useStill } from "./lines.tsx";
import { usePreviewWords } from "./words.ts";

export interface TextProps {
  /** What the text is called, for a person. */
  readonly name: string;
  readonly text: string;
  /** Where a comment on it belongs: the path of the file. */
  readonly path: string;
  /** For a text that is no file: how an instruction calls it. */
  readonly called?: string;
}

const FIRST_LINES = 500;

export function LinedText({ name, path, called, ...given }: TextProps) {
  const words = usePreviewWords();
  const all = useWords();
  const open = useOpenLine();
  const text = useStill(given.text, open.isAny);
  const [most, setMost] = useState(FIRST_LINES);
  const lines = useMemo(() => {
    // The tools of the agent count like this, and a comment names the number.
    const found = text.split("\n").map((line) => line.replace(/\r$/, ""));
    // The end of the last line is no line of its own.
    if (found.at(-1) === "") found.pop();
    return found;
  }, [text]);
  const shown = useMemo(() => lines.slice(0, most).map(exposedInText), [lines, most]);
  const table = useRef<HTMLTableElement>(null);
  const colors = useColors(path, shown, useSeen(table));
  if (lines.length === 0) return <p className="text-secondary">{words.files.emptyFile}</p>;
  const left = lines.length - most;
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted">{words.files.lines(lines.length)}</p>
      <Box label={words.files.text(name)} className="rounded-md border border-strong bg-surface">
        <table
          ref={table}
          onKeyDown={onLineKeys}
          className="w-full border-collapse font-mono text-sm"
        >
          <caption className="sr-only">{name}</caption>
          <thead className="sr-only">
            <tr>
              <th scope="col">{all.changes.line}</th>
              <th scope="col">{words.files.text(name)}</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((line, at) => {
              const place = { path, line: at + 1, isBefore: false, quote: lines[at] ?? "", called };
              const isOpen = open.isOpen(place.line, false);
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: a line of a file has no name but its number
                <Fragment key={at}>
                  <tr>
                    <td className="w-px px-1 text-end text-muted tabular-nums select-none">
                      <LineNumber
                        line={place.line}
                        isFirst={at === 0}
                        isOpen={isOpen}
                        onOpen={() => open.toggle(place.line, false)}
                      />
                    </td>
                    <td className="ps-2 pe-3 whitespace-pre">
                      <Code text={line} pieces={colors?.[at]} />
                    </td>
                  </tr>
                  <LineComments place={place} columns={2} isOpen={isOpen} onClose={open.close} />
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </Box>
      {left > 0 && (
        <Button isSmall onClick={() => setMost(most + 2_000)}>
          {words.files.more_lines(left)}
        </Button>
      )}
    </div>
  );
}
