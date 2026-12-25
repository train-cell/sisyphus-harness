/**
 * The memory explorer (plan §9.1, H7, §14). It searches the notes of this project in three ways, says why each hit ranked, and shows the
 * note with its source. Nothing here changes a note: a correction, a forgetting and a rebuild have no way on the server yet, and the page
 * says so instead of showing a button that does nothing.
 */
import type { ContractTypes } from "@harness/protocol";
import { type FormEvent, useState } from "react";
import { useList, useRead } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { Choice, TextField } from "../../ui/fields.tsx";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, Fact, Facts, LinkButton, Notice } from "../../ui/parts.tsx";
import { exposed, exposedName } from "../../ui/text.ts";
import type { NoteView } from "./note-text.tsx";
import { useMemoryWords } from "./words.ts";

type Hit = ContractTypes["MemoryHit"];
type Mode = "keyword" | "hybrid" | "deep";

/** What the server answers for a search: the hits, the way they were found, and whether the meaning search was there. */
interface Answer {
  readonly mode: string;
  readonly worker: { readonly available: boolean; readonly reason: string | null };
  readonly items: readonly Hit[];
}

export default function Memory(_: PageProps) {
  const words = useMemoryWords();
  const { project } = useSigned();
  const [typed, setTyped] = useState("");
  const [mode, setMode] = useState<Mode>("keyword");
  const [asked, setAsked] = useState<{ readonly query: string; readonly mode: Mode } | null>(null);
  const [isEmpty, setEmpty] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);

  const projectId = project?.id ?? null;
  const found = useRead<Answer>(
    projectId === null || asked === null
      ? null
      : `/memory/search?${new URLSearchParams({
          project_id: projectId,
          q: asked.query,
          mode: asked.mode,
          limit: "20",
        })}`,
  );
  const waiting = useList<{ note_id: string }>(
    projectId === null ? null : `/memory/probation?project_id=${encodeURIComponent(projectId)}`,
  );
  const waitingCount = waiting.data?.length ?? 0;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // The search is of what stands in the field now, not of an earlier word.
    const query = typed.trim();
    setEmpty(query === "");
    if (query === "") return;
    setOpened(null);
    setAsked({ query, mode });
  };

  return (
    <Page title={words.title} about={words.about}>
      {projectId === null && <Notice tone="quiet" sign="dot" title={words.noProject} />}

      <Part title={words.search.button}>
        <form aria-label={words.search.button} onSubmit={submit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]">
            <TextField
              label={words.search.field}
              value={typed}
              onChange={setTyped}
              most={500}
              problem={isEmpty ? words.search.empty : null}
            />
            <Choice
              label={words.search.how}
              value={mode}
              onChange={setMode}
              options={[
                ["keyword", words.search.keyword],
                ["hybrid", words.search.hybrid],
                ["deep", words.search.deep],
              ]}
              hint={words.search.about}
            />
          </div>
          <Button type="submit" look="main" sign="find">
            {words.search.button}
          </Button>
        </form>
      </Part>

      {asked !== null && projectId !== null && (
        <Loaded found={found}>
          {(answer) => <Results answer={answer} asked={asked} onOpen={setOpened} />}
        </Loaded>
      )}

      {opened !== null && projectId !== null && <NoteOf projectId={projectId} path={opened} />}

      <Part title={words.change}>
        <Notice tone="quiet" sign="skip" title={words.notYet}>
          <p>{words.notYetAbout}</p>
        </Notice>
      </Part>

      <p className="flex flex-wrap items-center gap-3">
        <span className="text-secondary">{words.waitingLink(waitingCount)}</span>
        <LinkButton to="/learn/memory/inbox" isSmall>
          {words.openInbox}
        </LinkButton>
      </p>
    </Page>
  );
}

function Results({
  answer,
  asked,
  onOpen,
}: {
  answer: Answer;
  asked: { readonly mode: Mode };
  onOpen: (path: string) => void;
}) {
  const words = useMemoryWords();
  // Asked for the meaning and got the words only: the page says so, and never lets it pass as the meaning.
  const byWordsOnly =
    asked.mode !== "keyword" && (!answer.worker.available || answer.mode === "keyword");
  return (
    <Part title={words.results} about={words.count(answer.items.length)}>
      {byWordsOnly && (
        <Notice tone="warn" sign="skip" title={words.meaningOff}>
          <p>
            {answer.worker.reason === null || answer.worker.reason === ""
              ? words.meaningNoReason
              : exposed(answer.worker.reason)}
          </p>
        </Notice>
      )}
      {answer.items.length === 0 ? (
        <Notice tone="quiet" sign="dot" title={words.none}>
          <p>{words.noneAbout}</p>
        </Notice>
      ) : (
        <ol className="space-y-3">
          {answer.items.map((hit) => (
            <HitRow key={hit.note_id} hit={hit} onOpen={onOpen} />
          ))}
        </ol>
      )}
    </Part>
  );
}

function HitRow({ hit, onOpen }: { hit: Hit; onOpen: (path: string) => void }) {
  const words = useMemoryWords();
  const format = useFormat();
  // A hit without a title is named by its file, so that it still has a name.
  const title = exposedName(hit.title ?? hit.rel_path);
  const { score } = hit;
  return (
    <li className="space-y-3 rounded-md border border-strong bg-surface p-4">
      <h3 className="font-semibold">{title}</h3>
      <p className="whitespace-pre-wrap">{exposed(hit.passage)}</p>
      <Facts>
        <Fact name={words.source}>
          <code className="break-all">{exposedName(hit.rel_path)}</code>
        </Fact>
        <Fact name={words.written}>{format.time(hit.valid_from)}</Fact>
        <Fact name={words.layer}>
          {hit.layer === undefined ? "—" : (words.layers[hit.layer] ?? hit.layer)}
        </Fact>
        <Fact name={words.old}>{hit.stale ? words.oldYes : words.notOld}</Fact>
        <Fact name={words.why}>
          <span className="block space-y-1">
            <span className="block tabular-nums">
              {words.words}: {format.percent(score.lexical)} · {words.exact}:{" "}
              {format.percent(score.exact_terms)} · {words.meaning}:{" "}
              {score.semantic === undefined ? words.notUsed : format.percent(score.semantic)} ·{" "}
              {words.together}: {format.percent(score.fused)}
            </span>
            <span className="block text-secondary">
              {words.reason}: {exposed(words.reasonOf(score.reason))}
            </span>
          </span>
        </Fact>
      </Facts>
      <Button isSmall onClick={() => onOpen(hit.rel_path)}>
        {words.read(title)}
      </Button>
    </li>
  );
}

/** The note that was opened, from its file: its text and where it came from. */
function NoteOf({ projectId, path }: { projectId: string; path: string }) {
  const words = useMemoryWords();
  const found = useRead<NoteView>(
    `/memory/note?${new URLSearchParams({ project_id: projectId, path })}`,
  );
  return (
    <Loaded found={found}>
      {(view) => {
        const origin = typeof view.note.origin_id === "string" ? view.note.origin_id : "user";
        return (
          <Part title={words.noteTitle}>
            <article className="space-y-3 rounded-md border border-strong bg-surface p-4">
              <h3 className="font-semibold">{exposedName(String(view.note.title ?? ""))}</h3>
              <Facts>
                <Fact name={words.writtenBy}>
                  {origin === "user" ? words.you : words.program(exposedName(origin))}
                </Fact>
                <Fact name={words.source}>
                  <code className="break-all">{exposedName(view.rel_path)}</code>
                </Fact>
              </Facts>
              <p className="whitespace-pre-wrap">{exposed(view.body)}</p>
            </article>
          </Part>
        );
      }}
    </Loaded>
  );
}
