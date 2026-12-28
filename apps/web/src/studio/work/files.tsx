/**
 * The files of the project (plan §14 "file tree"), or of the folder in which a run works. Only reading: a comment on a line is the way to a
 * change, because it becomes an instruction for a run.
 */
import type { FileText, FileTree, PreviewKind, RunView } from "@harness/bff/wire";
import { useState } from "react";
import { useRead } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { isPicture, previewKindOf } from "../../preview/kinds.ts";
import { LinedText, type TextProps } from "../../preview/lined-text.tsx";
import { CommentsOn } from "../../preview/lines.tsx";
import { PendingForRun, PendingForTask } from "../../preview/pending.tsx";
import { isTooLong, Preview, TooLong } from "../../preview/preview.tsx";
import { usePreviewWords } from "../../preview/words.ts";
import { goneRunOf } from "../../run/states.ts";
import { linkTo, pathTo, runPath, useNamed } from "../../ui/address.ts";
import { Icon } from "../../ui/icons.tsx";
import { Empty, Loaded, Partial, Redacted } from "../../ui/loaded.tsx";
import { Page } from "../../ui/page.tsx";
import { Button, LinkButton } from "../../ui/parts.tsx";
import { exposedName, oneLine } from "../../ui/text.ts";

const HERE = "/work/files";

export default function Files({ rest: [runId] }: PageProps) {
  const words = usePreviewWords();
  const { project } = useSigned();
  const run = useRead<RunView>(runId === undefined ? null : `/runs/${encodeURIComponent(runId)}`);
  const page = runId === undefined ? HERE : `${HERE}/${runId}`;
  const of = runId === undefined ? "" : `run=${encodeURIComponent(runId)}&`;
  const path = useNamed("file");
  const body = (topic: string | null) => (
    <CommentsOn value={topic}>
      <div className="grid gap-6 lg:grid-cols-[minmax(14rem,1fr)_minmax(0,3fr)]">
        <nav aria-label={words.files.tree} className="min-w-0 lg:max-h-[75dvh] lg:overflow-y-auto">
          <Folder of={of} page={page} path="." chosen={path} />
        </nav>
        <div className="min-w-0">
          {path === null ? (
            <Empty sign="files" title={words.files.choose} />
          ) : (
            <File key={path} runId={runId} path={path} />
          )}
        </div>
      </div>
    </CommentsOn>
  );
  if (runId === undefined)
    return (
      <Page isWide title={words.files.title} about={words.files.about}>
        {project !== null && <PendingForTask projectId={project.id} />}
        {body(project?.id ?? null)}
      </Page>
    );
  return (
    <Page
      isWide
      title={words.files.title}
      about={words.files.ofRun}
      actions={
        <LinkButton to={runPath(runId)}>
          {run.data === undefined ? runId : oneLine(run.data.run.contract.goal, 60)}
        </LinkButton>
      }
    >
      <Loaded found={run}>
        {(view) => (
          <>
            <PendingForRun
              sessionId={view.run.session_id}
              isAtWork={view.run.receipt === undefined}
              isGone={goneRunOf(view) !== null}
            />
            {body(view.run.session_id)}
          </>
        )}
      </Loaded>
    </Page>
  );
}

interface FolderProps {
  /** The run whose folder it is, as the address wants it, or nothing. */
  readonly of: string;
  readonly page: string;
  readonly path: string;
  readonly chosen: string | null;
}

type Item = FileTree["items"][number];

/** Folders come before files, as people look for them. */
const inOrder = (items: readonly Item[]): readonly Item[] =>
  [...items].sort((a, b) => Number(b.kind === "dir") - Number(a.kind === "dir"));

function Folder({ of, page, path, chosen }: FolderProps) {
  const words = usePreviewWords();
  const found = useRead<FileTree>(`/files/tree?${of}path=${encodeURIComponent(path)}`);
  return (
    <Loaded found={found}>
      {({ items, truncated }) => (
        <>
          {items.length === 0 && <p className="ps-7 text-muted">{words.files.empty}</p>}
          <ul className={path === "." ? "" : "ms-3 border-s border-subtle ps-1"}>
            {inOrder(items).map((item) => (
              <li key={item.path}>
                {item.kind === "dir" ? (
                  <Branch of={of} page={page} path={item.path} chosen={chosen} />
                ) : (
                  <Leaf page={page} item={item} isChosen={item.path === chosen} />
                )}
              </li>
            ))}
          </ul>
          {truncated && <Partial>{words.files.more}</Partial>}
        </>
      )}
    </Loaded>
  );
}

const nameOf = (path: string): string => exposedName(path.slice(path.lastIndexOf("/") + 1));
const ROW =
  "flex min-h-8 w-full items-center gap-2 rounded px-1.5 text-start font-mono text-sm hover:bg-elevated";

function Branch(props: FolderProps) {
  const { path, chosen } = props;
  const [isOpen, setOpen] = useState(chosen?.startsWith(`${path}/`) === true);
  return (
    <>
      <button type="button" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)} className={ROW}>
        <Icon sign="open" className={`text-muted ${isOpen ? "rotate-90" : ""}`} />
        <span className="min-w-0">{nameOf(path)}</span>
      </button>
      {isOpen && <Folder {...props} />}
    </>
  );
}

function Leaf({ page, item, isChosen }: { page: string; item: Item; isChosen: boolean }) {
  const { files } = usePreviewWords();
  const why = item.hidden
    ? files.hidden
    : item.kind === "link"
      ? files.link
      : item.kind === "other"
        ? files.other
        : null;
  if (why !== null)
    return (
      <p className="min-h-8 px-1.5 py-1 ps-7 text-sm text-muted">
        <span className="font-mono">{nameOf(item.path)}</span> · {why}
      </p>
    );
  return (
    <a
      {...linkTo(pathTo(page, "file", item.path))}
      aria-current={isChosen ? "true" : undefined}
      className={`${ROW} ps-7 ${isChosen ? "bg-amber-soft font-semibold" : ""}`}
    >
      <span className="min-w-0">{nameOf(item.path)}</span>
    </a>
  );
}

interface FileProps {
  readonly runId: string | undefined;
  readonly path: string;
}

/** A picture stays at the server, which gives it to the frame alone. Everything else is read as text. */
function File(props: FileProps) {
  const { runId, path } = props;
  if (!isPicture(path)) return <TextFile {...props} />;
  const name = exposedName(path);
  return (
    <section aria-labelledby="file" className="space-y-3">
      <h2 id="file" className="min-w-0 font-mono font-semibold">
        {name}
      </h2>
      <Preview
        name={name}
        kind="picture"
        path={path}
        {...(runId === undefined ? {} : { run: runId })}
      />
    </section>
  );
}

function TextFile({ runId, path }: FileProps) {
  const words = usePreviewWords();
  const of = runId === undefined ? "" : `run=${encodeURIComponent(runId)}&`;
  const kind = previewKindOf(path);
  const [isDrawn, setDrawn] = useState(kind !== null);
  const found = useRead<FileText>(`/files/content?${of}path=${encodeURIComponent(path)}`);
  const name = exposedName(path);
  return (
    <section aria-labelledby="file" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="file" className="min-w-0 font-mono font-semibold">
          {name}
        </h2>
        {kind !== null && (
          <Button isSmall onClick={() => setDrawn(!isDrawn)}>
            {isDrawn ? words.close : words.open}
          </Button>
        )}
      </div>
      <Loaded found={found}>
        {({ text, redacted }) => (
          <>
            {redacted && <Redacted />}
            {isDrawn && kind !== null ? (
              <Drawn name={name} kind={kind} text={text} path={path} />
            ) : (
              <LinedText name={name} text={text} path={path} />
            )}
          </>
        )}
      </Loaded>
    </section>
  );
}

function Drawn({ name, kind, text, path }: { kind: PreviewKind } & TextProps) {
  if (!isTooLong(text) && text.trim() !== "")
    return <Preview name={name} kind={kind} text={text} />;
  return (
    <>
      {text.trim() !== "" && <TooLong />}
      <LinedText name={name} text={text} path={path} />
    </>
  );
}
