/**
 * The files that are different since the run has begun: a diff for each, in one column or in two, and the file itself as a page where it is
 * one. A comment on a line becomes an instruction for the run.
 */
import type { DiffView, FileText, OrderView, PreviewKind } from "@harness/bff/wire";
import { memo, useEffect, useMemo, useState } from "react";
import { isSignedOut } from "../api/client.ts";
import { useRead } from "../api/read.ts";
import { isPicture, previewKindOf } from "../preview/kinds.ts";
import { isTooLong, Preview, TooLong } from "../preview/preview.tsx";
import { usePreviewWords } from "../preview/words.ts";
import { useWide } from "../ui/hooks.ts";
import { Icon } from "../ui/icons.tsx";
import { useLayout } from "../ui/layout.ts";
import { Loaded, Redacted } from "../ui/loaded.tsx";
import { Box, Button, State, Wrong } from "../ui/parts.tsx";
import { exposedName, plain } from "../ui/text.ts";
import { useWords } from "../words/index.ts";
import { type useDiff, useOrder } from "./data.ts";
import { Diff } from "./diff.tsx";

/** More files begin closed, so that the list of them can still be seen at once. */
const OPEN_FILES = 6;
const FIRST_LINES = 200;

interface ChangesProps {
  readonly diff: ReturnType<typeof useDiff>;
  readonly run: { readonly run_id: string; readonly session_id: string };
}

export function Changes({ diff, run }: ChangesProps) {
  const words = useWords();
  const isWide = useWide();
  const { diff: look, order: by, set } = useLayout();
  const { data, error, isPlaceholderData, isFetching, refetch } = diff;
  const isByWeight = by === "weight";
  const paths = useMemo(() => data?.files.map(({ path }) => path) ?? [], [data]);
  const order = useOrder(run.run_id, paths, isByWeight);
  const failure = error !== null && !isSignedOut(error) && (
    <Wrong error={error} title={words.changes.failed} onAgain={() => void refetch()} />
  );
  if (data === undefined) return failure || <p role="status">{words.loading}</p>;
  const { files, base_revision } = data;
  const isSplit = isWide && look === "split";
  const weights = isByWeight ? order.data : undefined;
  const sorted = inOrder(files, weights);
  return (
    <div className="space-y-4" aria-busy={isFetching}>
      {failure}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-secondary">
          {files.length > 0 && `${words.changes.files(files.length)} · `}
          {base_revision === null
            ? words.changes.sinceNothing
            : words.changes.since(base_revision.slice(0, 12))}
        </p>
        <div className="flex flex-wrap gap-2">
          {files.length > 1 && (
            <Button
              isSmall
              look="quiet"
              aria-pressed={isByWeight}
              onClick={() => set({ order: isByWeight ? "name" : "weight" })}
            >
              {words.changes.byWeight}
            </Button>
          )}
          {/* Two columns need room. A narrow window has one, whatever was chosen in a wide one. */}
          {isWide && files.length > 0 && (
            <Button
              isSmall
              look="quiet"
              aria-pressed={isSplit}
              onClick={() => set({ diff: isSplit ? "unified" : "split" })}
            >
              {words.changes.split}
            </Button>
          )}
        </div>
      </div>
      {isByWeight && files.length > 1 && <OrderState order={order} />}
      {isPlaceholderData && (
        <p>
          <State sign="again" tone="warn">
            {words.changes.updating}
          </State>
        </p>
      )}
      {files.length === 0 && !isPlaceholderData && <p>{words.changes.none}</p>}
      {sorted.map(({ file, weight }, at) => (
        <File
          key={file.path}
          file={file}
          weight={weight}
          runId={run.run_id}
          isOpen={at < OPEN_FILES}
          isSplit={isSplit}
        />
      ))}
    </div>
  );
}

type Changed = DiffView["files"][number];
type Weight = OrderView["files"][number] | null;

/** A file of which the answer does not know yet stands behind the others. */
function inOrder(files: readonly Changed[], weights: OrderView | undefined) {
  if (weights === undefined) return files.map((file) => ({ file, weight: null as Weight }));
  const places = new Map(weights.files.map((one, at) => [one.path, { at, one }]));
  return files
    .map((file) => ({ file, known: places.get(file.path) }))
    .toSorted((a, b) => (a.known?.at ?? files.length) - (b.known?.at ?? files.length))
    .map(({ file, known }) => ({ file, weight: known?.one ?? null }));
}

/** The first answer can take a while, and the files stay where they are until then. */
function OrderState({ order }: { order: ReturnType<typeof useOrder> }) {
  const { changes } = useWords();
  const { data, error, refetch } = order;
  if (error !== null && !isSignedOut(error))
    return <Wrong error={error} title={changes.noOrder} onAgain={() => void refetch()} />;
  return (
    <p role="status" className="text-sm text-secondary">
      {data === undefined
        ? changes.ordering
        : data.unknown === null
          ? changes.ordered
          : `${changes.notAllOrdered}: ${plain(data.unknown)}`}
    </p>
  );
}

const File = memo(function File({
  file,
  weight,
  runId,
  isOpen,
  isSplit,
}: {
  file: Changed;
  weight: Weight;
  runId: string;
  isOpen: boolean;
  isSplit: boolean;
}) {
  const words = useWords();
  const preview = usePreviewWords();
  const [isDrawn, setDrawn] = useState(false);
  const [most, setMost] = useState(FIRST_LINES);
  const { path, how, added, removed, lines, why, by_run } = file;
  const left = lines.length - most;
  const shown = useMemo(() => lines.slice(0, most), [lines, most]);
  const kind = how === "deleted" ? null : isPicture(path) ? "picture" : previewKindOf(path);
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
          {weight !== null && ` · ${words.changes.usedBy(weight)}`}
        </span>
      </summary>
      <div className="border-t border-subtle">
        {kind !== null && (
          <div className="space-y-3 border-b border-subtle p-2">
            <Button isSmall aria-expanded={isDrawn} onClick={() => setDrawn(!isDrawn)}>
              {isDrawn ? preview.close : preview.open}
              <span className="sr-only">: {name}</span>
            </Button>
            {isDrawn &&
              (kind === "picture" ? (
                <Preview name={name} kind={kind} path={path} run={runId} />
              ) : (
                <Drawn file={file} runId={runId} kind={kind} />
              ))}
          </div>
        )}
        {lines.length > 0 && !isDrawn && (
          <Box label={name}>
            <Diff path={path} name={name} lines={shown} isSplit={isSplit} />
          </Box>
        )}
        {left > 0 && !isDrawn && (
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

/** The whole file as it is now, where the run works. The diff has only parts of it. */
function Drawn({ file, runId, kind }: { file: Changed; runId: string; kind: PreviewKind }) {
  const name = exposedName(file.path);
  const found = useRead<FileText>(
    `/files/content?run=${encodeURIComponent(runId)}&path=${encodeURIComponent(file.path)}`,
  );
  const { refetch } = found;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another diff of the file means another text
  useEffect(() => void refetch(), [file]);
  return (
    <Loaded found={found}>
      {({ text, redacted }) => (
        <>
          {redacted && <Redacted />}
          {isTooLong(text) ? <TooLong /> : <Preview name={name} kind={kind} text={text} />}
        </>
      )}
    </Loaded>
  );
}
