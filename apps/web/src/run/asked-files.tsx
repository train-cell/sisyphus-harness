/** The files that a question would change, with every line, before its buttons (plan H13 "Review flow", D240). */
import type { AskedFile, DiffLine, FilesCard, Question } from "@harness/bff/wire";
import { useMemo, useState } from "react";
import { isSignedOut } from "../api/client.ts";
import { useRead } from "../api/read.ts";
import { Box, Button, State, Wrong } from "../ui/parts.tsx";
import { exposedInText, exposedName } from "../ui/text.ts";
import { useWords } from "../words/index.ts";

const COLORS: Readonly<Record<DiffLine["sign"], string>> = {
  "+": "bg-pass/12",
  "-": "bg-fail/12",
  " ": "",
  "~": "text-muted",
};
/** So many lines of a file stand open at once. */
const FIRST_LINES = 200;

/** Undefined as long as the lines are on their way: nobody says yes before they are there. */
export function useAskedFiles({ approval_id, files }: Question) {
  const path = files === undefined ? null : `/approvals/${encodeURIComponent(approval_id)}/files`;
  // The lines of a question never change, and another question has another ID.
  return useRead<FilesCard>(path, { still: true });
}

export function AskedFiles({ found }: { readonly found: ReturnType<typeof useAskedFiles> }) {
  const words = useWords();
  const { data, error, refetch } = found;
  if (data === undefined)
    return error === null || isSignedOut(error) ? (
      <p role="status" className="text-sm text-secondary">
        {words.question.files.loading}
      </p>
    ) : (
      <Wrong error={error} title={words.question.files.failed} onAgain={() => void refetch()} />
    );
  return (
    <div className="space-y-3">
      {data.files.map((file) => (
        <File key={file.path} file={file} />
      ))}
    </div>
  );
}

function File({ file }: { readonly file: AskedFile }) {
  const words = useWords();
  const say = words.question.files;
  const [most, setMost] = useState(FIRST_LINES);
  const { path, how, added, removed, lines, missing, partial, why } = file;
  const shown = useMemo(() => lines.slice(0, most), [lines, most]);
  const name = exposedName(path);
  const less = [
    ...(why === null ? [] : [say.why[why]]),
    ...(missing === 0 ? [] : [say.missing(missing)]),
    ...(partial === 0 ? [] : [say.partial(partial)]),
  ];
  return (
    <div className="overflow-hidden rounded-md border border-strong bg-canvas">
      <h4 className="flex flex-wrap items-center gap-x-2.5 border-b border-subtle px-3 py-2 text-sm">
        <span className="min-w-0 font-mono font-medium">{name}</span>
        <span className="text-secondary">{words.changes.how[how]}</span>
        {added !== null && removed !== null && (
          <span>
            <span className="text-pass">+{added}</span>{" "}
            <span className="text-fail">−{removed}</span>
            <span className="sr-only">
              {" "}
              ({added} {words.changes.added}, {removed} {words.changes.removed})
            </span>
          </span>
        )}
      </h4>
      {less.map((text) => (
        <p key={text} className="px-3 py-2 text-sm">
          <State sign="warn" tone="warn">
            {text}
          </State>
        </p>
      ))}
      {shown.length > 0 && (
        <Box label={say.linesOf(name)}>
          <Lines lines={shown} name={name} />
        </Box>
      )}
      {lines.length > most && (
        <div className="p-2">
          <Button isSmall onClick={() => setMost(most + 1_000)}>
            {words.changes.more(lines.length - most)}
          </Button>
        </div>
      )}
    </div>
  );
}

function Lines({ lines, name }: { readonly lines: readonly DiffLine[]; readonly name: string }) {
  const words = useWords();
  return (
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
        {lines.map(({ sign, old, now, text }, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a line of a diff has no name but its place
          <tr key={at} className={COLORS[sign]}>
            <td className="w-px px-1 text-end text-muted tabular-nums select-none">{old}</td>
            <td className="w-px pe-1 text-end text-muted tabular-nums select-none">{now}</td>
            <td className="pe-3 whitespace-pre">
              {sign === "~" ? (
                <span className="text-muted">⋯ {words.changes.left}</span>
              ) : (
                <>
                  <span className="select-none">{sign} </span>
                  {sign !== " " && (
                    <span className="sr-only">
                      {sign === "+" ? words.changes.added : words.changes.removed}{" "}
                    </span>
                  )}
                  {exposedInText(text)}
                </>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
