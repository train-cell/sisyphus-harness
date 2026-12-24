/** The files that are different since the run has begun, as one unified diff for each file. */
import type { DiffLine, DiffView } from "@harness/bff/wire";
import { memo, useState } from "react";
import { isSignedOut } from "./api.ts";
import type { useDiff } from "./data.ts";
import { Icon } from "./icons.tsx";
import { Box, Button, State, Wrong } from "./parts.tsx";
import { exposedInText, exposedName, plain } from "./text.ts";
import { useWords } from "./words/index.ts";

/** More files begin closed, so that the list of them can still be seen at once. */
const OPEN_FILES = 6;
const FIRST_LINES = 200;

export function Changes({ diff }: { diff: ReturnType<typeof useDiff> }) {
  const words = useWords();
  const { data, error, isPlaceholderData, isFetching, refetch } = diff;
  const failure = error !== null && !isSignedOut(error) && (
    <Wrong error={error} title={words.changes.failed} onAgain={() => void refetch()} />
  );
  if (data === undefined) return failure || <p role="status">{words.loading}</p>;
  const { files, base_revision } = data;
  return (
    <div className="space-y-4" aria-busy={isFetching}>
      {failure}
      <p className="text-sm text-secondary">
        {files.length > 0 && `${words.changes.files(files.length)} · `}
        {base_revision === null
          ? words.changes.sinceNothing
          : words.changes.since(base_revision.slice(0, 12))}
      </p>
      {isPlaceholderData && (
        <p>
          <State sign="again" tone="warn">
            {words.changes.updating}
          </State>
        </p>
      )}
      {files.length === 0 && !isPlaceholderData && <p>{words.changes.none}</p>}
      {files.map((file, at) => (
        <File key={file.path} file={file} isOpen={at < OPEN_FILES} />
      ))}
    </div>
  );
}

const File = memo(function File({
  file,
  isOpen,
}: {
  file: DiffView["files"][number];
  isOpen: boolean;
}) {
  const words = useWords();
  const [most, setMost] = useState(FIRST_LINES);
  const { path, how, added, removed, lines, why, by_run } = file;
  const left = lines.length - most;
  const name = exposedName(path);
  return (
    <details
      open={isOpen}
      className="group overflow-hidden rounded-md border border-strong bg-surface"
    >
      <summary className="flex min-h-11 list-none flex-wrap items-center gap-x-2.5 px-3 py-2 hover:bg-elevated">
        <Icon sign="open" className="text-muted group-open:rotate-90" />
        <span className="min-w-0 font-mono text-sm font-medium">{name}</span>
        <span className="text-sm text-secondary">{words.changes.how[how]}</span>
        <span className="text-sm">
          <span className="text-pass">+{added}</span> <span className="text-fail">−{removed}</span>
          <span className="sr-only">
            {" "}
            ({added} {words.changes.added}, {removed} {words.changes.removed})
          </span>
        </span>
        <span className="text-sm text-muted">
          {by_run ? words.changes.byRun : words.changes.notByRun}
        </span>
      </summary>
      <div className="border-t border-subtle">
        {lines.length > 0 && (
          <Box label={name}>
            <table className="w-full border-collapse font-mono text-sm">
              <caption className="sr-only">{name}</caption>
              <thead className="sr-only">
                <tr>
                  <th scope="col">{words.changes.line} −</th>
                  <th scope="col">{words.changes.line} +</th>
                  <th scope="col">{words.changes.title}</th>
                </tr>
              </thead>
              <tbody>
                {lines.slice(0, most).map((line, at) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a line of a diff has no name but its place
                  <Row key={at} line={line} />
                ))}
              </tbody>
            </table>
          </Box>
        )}
        {left > 0 && (
          <div className="p-2">
            <Button isSmall onClick={() => setMost(most + 1_000)}>
              {words.changes.more(left)}
            </Button>
          </div>
        )}
        {why !== null && <p className="p-3 text-sm text-secondary">{plain(why)}</p>}
      </div>
    </details>
  );
});

const ROWS: Readonly<Record<DiffLine["sign"], string>> = {
  "+": "bg-pass/12",
  "-": "bg-fail/12",
  " ": "",
  "~": "text-muted",
};

function Row({ line: { sign, old, now, text } }: { line: DiffLine }) {
  const words = useWords();
  if (sign === "~")
    return (
      <tr className="bg-elevated text-muted">
        <td colSpan={3} className="px-3 py-1 font-sans">
          ⋯ {words.changes.left}
        </td>
      </tr>
    );
  return (
    <tr className={ROWS[sign]}>
      <td className="w-px px-2 text-end text-muted tabular-nums select-none">{old}</td>
      <td className="w-px pe-2 text-end text-muted tabular-nums select-none">{now}</td>
      <td className="pe-3 whitespace-pre">
        <span aria-hidden="true" className="inline-block w-4 select-none">
          {sign === "-" ? "−" : sign}
        </span>
        {sign !== " " && (
          <span className="sr-only">
            {sign === "+" ? words.changes.added : words.changes.removed}:{" "}
          </span>
        )}
        {/* What nobody would see could still be read by a compiler, so it is written out. */}
        {exposedInText(text)}
      </td>
    </tr>
  );
}
