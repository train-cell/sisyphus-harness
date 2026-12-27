/** What a tool or a check has said. It is asked for only when somebody opens it, and it is always shown as text. */
import { useId, useState } from "react";
import { Preview } from "../preview/preview.tsx";
import { useFormat } from "../ui/format.ts";
import { Redacted } from "../ui/loaded.tsx";
import { Box, Button, Wrong } from "../ui/parts.tsx";
import { firstLines, plain } from "../ui/text.ts";
import { useWords } from "../words/index.ts";
import { pictureIn, useContent, wordsIn } from "./data.ts";

const FIRST_LINES = 200;
const MORE_LINES = 2_000;

interface OutputProps {
  readonly runId: string;
  readonly handle: string;
  /** Of what, for whoever hears the button without seeing the line above it. */
  readonly of: string;
  readonly label?: string;
  /** The record keeps the answer of a tool as a message, and the words stand inside of it. */
  readonly isMessage?: boolean;
  /** The browser of a run keeps pictures of web pages. They are shown under its words, in a frame of their own (plan §14, H13). */
  readonly isBrowser?: boolean;
}

export function Output({
  runId,
  handle,
  of,
  label,
  isMessage = false,
  isBrowser = false,
}: OutputProps) {
  const words = useWords();
  const id = useId();
  const [isOpen, setOpen] = useState(false);
  const { data, error, refetch } = useContent(runId, handle, isOpen);
  const name = label ?? words.call.output;
  const picture = isBrowser && data !== undefined ? pictureIn(wordsIn(data.text)) : null;
  return (
    <div className="mt-1">
      <Button
        isSmall
        look="quiet"
        sign={isOpen ? "down" : "open"}
        aria-expanded={isOpen}
        aria-controls={id}
        onClick={() => setOpen(!isOpen)}
        className="-ms-2.5"
      >
        {name}
        <span className="sr-only">: {of}</span>
      </Button>
      <div id={id} hidden={!isOpen}>
        {isOpen && data === undefined && error === null && <p role="status">{words.loading}</p>}
        {error !== null && <Wrong error={error} onAgain={() => void refetch()} />}
        {data?.isRedacted && <Redacted />}
        {data !== undefined && (
          <Lines
            text={isMessage ? wordsIn(data.text) : data.text}
            shown={data.shown}
            total={data.total}
            label={`${name}: ${of}`}
          />
        )}
        {picture !== null && (
          <div className="mt-2">
            <Preview name={of} kind="picture" run={runId} sha256={picture} />
          </div>
        )}
      </div>
    </div>
  );
}

function Lines({
  text,
  shown,
  total,
  label,
}: {
  text: string;
  shown: number;
  total: number;
  label: string;
}) {
  const words = useWords();
  const format = useFormat();
  const [most, setMost] = useState(FIRST_LINES);
  const { shown: lines, left } = firstLines(plain(text), most);
  if (lines.trim() === "") return <p className="text-secondary">{words.call.noOutput}</p>;
  return (
    <div className="space-y-2">
      <Box label={label} className="max-h-96 rounded-md border border-subtle bg-elevated">
        <pre className="p-3 font-mono text-sm whitespace-pre-wrap">{lines}</pre>
      </Box>
      {left > 0 && (
        <Button isSmall onClick={() => setMost(most + MORE_LINES)}>
          {words.call.moreLines(left)}
        </Button>
      )}
      {shown < total && (
        <p className="text-sm text-warn">
          {words.call.cut(format.bytes(shown), format.bytes(total))}
        </p>
      )}
    </div>
  );
}
