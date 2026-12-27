/**
 * The memory explorer (plan §9.1, H7, §14). It searches the notes of this project in three ways, says why each hit ranked, and shows the
 * note with its source. A note can be corrected or forgotten, and the index can be rebuilt; each of these says what goes and what stays,
 * asks once, and says how it went only when the server has said so.
 */

import type { Forgotten, RebuildAnswer, Remembered } from "@harness/bff/wire";
import type { ContractTypes } from "@harness/protocol";
import { type FormEvent, useState } from "react";
import { type Sent, useChange } from "../../api/change.ts";
import { ApiFailed } from "../../api/client.ts";
import { useList, useRead } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { ConsequenceButton, Outcome } from "../../ui/consequence.tsx";
import { Choice, TextArea, TextField } from "../../ui/fields.tsx";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, Fact, Facts, LinkButton, Notice } from "../../ui/parts.tsx";
import { exposed, exposedName } from "../../ui/text.ts";
import type { NoteView } from "./note-text.tsx";
import { useMemoryWords } from "./words.ts";

type Hit = ContractTypes["MemoryHit"];
type Mode = "keyword" | "hybrid" | "deep";

/** Every page of the memory shows the same notes, so a change of one is read again by the search, the inbox, the map and the note. */
const MEMORY = ["/memory/"];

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
  // What a change said, kept here: the row of the note goes away with a forgetting.
  const [told, setTold] = useState("");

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

      {told !== "" && (
        <p role="status" className="empty:hidden">
          {told}
        </p>
      )}

      {asked !== null && projectId !== null && (
        <Loaded found={found}>
          {(answer) => <Results answer={answer} asked={asked} onOpen={setOpened} />}
        </Loaded>
      )}

      {opened !== null && projectId !== null && (
        <NoteOf projectId={projectId} path={opened} tell={setTold} onGone={() => setOpened(null)} />
      )}

      <Part title={words.act.rebuild} about={words.act.rebuildAbout}>
        <RebuildIndex tell={setTold} />
      </Part>

      <p className="flex flex-wrap items-center gap-3">
        {projectId !== null && (
          <span className="text-secondary">
            {waiting.data === undefined
              ? waiting.error === null
                ? words.waitingRead
                : words.waitingFailed
              : words.waitingLink(waiting.data.length, waiting.isMore)}
          </span>
        )}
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

/** The note that was opened, from its file: its text, where it came from, and what may be done with it. */
function NoteOf({
  projectId,
  path,
  tell,
  onGone,
}: {
  projectId: string;
  path: string;
  tell: (said: string) => void;
  onGone: () => void;
}) {
  const words = useMemoryWords();
  const found = useRead<NoteView>(
    `/memory/note?${new URLSearchParams({ project_id: projectId, path })}`,
  );
  return (
    <Loaded found={found}>
      {(view) => {
        // Who wrote a note that does not say it is not known, and the page never calls it a word of the person.
        const origin = typeof view.note.origin_id === "string" ? view.note.origin_id : null;
        return (
          <>
            <Part title={words.noteTitle}>
              <article className="space-y-3 rounded-md border border-strong bg-surface p-4">
                <h3 className="font-semibold">{exposedName(String(view.note.title ?? ""))}</h3>
                <Facts>
                  <Fact name={words.writtenBy}>
                    {origin === null
                      ? words.unknown
                      : origin === "user"
                        ? words.you
                        : words.program(exposedName(origin))}
                  </Fact>
                  <Fact name={words.source}>
                    <code className="break-all">{exposedName(view.rel_path)}</code>
                  </Fact>
                </Facts>
                <p className="whitespace-pre-wrap">{exposed(view.body)}</p>
              </article>
            </Part>
            <Part title={words.change}>
              <NoteActions view={view} tell={tell} onGone={onGone} />
            </Part>
          </>
        );
      }}
    </Loaded>
  );
}

/** The changes of one note: correct it, or forget it. Each is sent with the digest of the text that the page shows. */
function NoteActions({
  view,
  tell,
  onGone,
}: {
  view: NoteView;
  tell: (said: string) => void;
  onGone: () => void;
}) {
  const words = useMemoryWords();
  const [isCorrecting, setCorrecting] = useState(false);
  const id = typeof view.note.note_id === "string" ? view.note.note_id : "";
  const digest = typeof view.note.content_sha256 === "string" ? view.note.content_sha256 : "";
  const forget = useChange<{ content_sha256: string }, Forgotten>({
    method: "POST",
    path: `/memory/notes/${encodeURIComponent(id)}/forget`,
    touches: MEMORY,
    onDone: (answer) => {
      tell(
        [
          words.act.forgotten,
          words.act.forgottenCopies(answer.backups.length),
          answer.made_from_it.length === 0
            ? ""
            : words.act.forgottenMade(answer.made_from_it.length),
        ]
          .filter((line) => line !== "")
          .join(" "),
      );
      onGone();
    },
  });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Button isSmall aria-expanded={isCorrecting} onClick={() => setCorrecting(!isCorrecting)}>
          {words.act.correct}
        </Button>
        <ConsequenceButton
          change={forget}
          body={{ content_sha256: digest }}
          look="danger"
          isSmall
          title={words.act.forgetTitle}
          about={
            <>
              <p>{words.act.forgetAbout}</p>
              <p>{words.act.forgetStays}</p>
              <p>{words.act.cannotUndo}</p>
            </>
          }
          yes={words.act.forgetYes}
        >
          {words.act.forget}
        </ConsequenceButton>
      </div>
      <ChangeOutcome state={forget.state} />
      {isCorrecting && (
        <CorrectForm
          view={view}
          digest={digest}
          id={id}
          tell={tell}
          onClose={() => setCorrecting(false)}
        />
      )}
    </div>
  );
}

/** The corrected text, sent as a note of its own. The answer says whether the new note is in force or waits for the person's yes. */
function CorrectForm({
  view,
  digest,
  id,
  tell,
  onClose,
}: {
  view: NoteView;
  digest: string;
  id: string;
  tell: (said: string) => void;
  onClose: () => void;
}) {
  const words = useMemoryWords();
  const [title, setTitle] = useState(String(view.note.title ?? ""));
  // The text of the note as it is kept, without the newline at its end: that newline is not part of what the person wrote.
  const [body, setBody] = useState(view.body.trimEnd());
  const [isEmpty, setEmpty] = useState(false);
  const layer = view.rel_path.split("/")[0] ?? "";
  const tags = Array.isArray(view.members.tags)
    ? view.members.tags.filter((tag): tag is string => typeof tag === "string")
    : [];
  const correct = useChange<
    { content_sha256: string; layer: string; title: string; body: string; tags: string[] },
    Remembered
  >({
    method: "POST",
    path: `/memory/notes/${encodeURIComponent(id)}/correct`,
    touches: MEMORY,
    onDone: (answer) => {
      tell(
        [words.act.corrected, answer.waits === "" ? words.act.inForce : words.act.waitsNow].join(
          " ",
        ),
      );
      onClose();
    },
  });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const clean = { title: title.trim(), body: body.trim() };
    setEmpty(clean.title === "" || clean.body === "");
    if (clean.title === "" || clean.body === "") return;
    void correct.send({
      content_sha256: digest,
      layer,
      title: clean.title,
      body: clean.body,
      tags,
    });
  };

  return (
    <form
      aria-label={words.act.correct}
      onSubmit={submit}
      className="space-y-4 rounded-md border border-strong bg-surface p-4"
    >
      <p className="text-secondary">{words.act.correctAbout}</p>
      <TextField
        label={words.act.correctTitle}
        value={title}
        onChange={setTitle}
        most={200}
        problem={isEmpty && title.trim() === "" ? words.act.correctEmpty : null}
      />
      <TextArea
        label={words.act.correctText}
        value={body}
        onChange={setBody}
        rows={6}
        problem={isEmpty && body.trim() === "" ? words.act.correctEmpty : null}
      />
      <div className="flex flex-wrap gap-3">
        <Button look="main" type="submit" isBusy={correct.state.at === "sending"}>
          {words.act.correctSend}
        </Button>
        <Button onClick={onClose}>{words.act.correctStop}</Button>
      </div>
      <ChangeOutcome state={correct.state} />
    </form>
  );
}

/** Rebuilds the index from the files. The decisions stay; a file that could not be taken in is named, not explained. */
function RebuildIndex({ tell }: { tell: (said: string) => void }) {
  const words = useMemoryWords();
  const rebuild = useChange<Record<string, never>, RebuildAnswer>({
    method: "POST",
    path: "/memory/rebuild",
    touches: MEMORY,
    onDone: (answer) =>
      tell(
        [
          words.act.rebuilt,
          answer.items.length === 0 ? "" : words.act.rebuiltProblems(answer.items.length),
        ]
          .filter((line) => line !== "")
          .join(" "),
      ),
  });
  return (
    <ConsequenceButton
      change={rebuild}
      body={{}}
      look="usual"
      title={words.act.rebuildTitle}
      about={<p>{words.act.rebuildAbout}</p>}
      yes={words.act.rebuildYes}
    >
      {words.act.rebuild}
    </ConsequenceButton>
  );
}

/** What a change said when it was refused or could not be told: the note changed (its own words), or the shared words for the rest. */
function ChangeOutcome<T>({ state }: { state: Sent<T> }) {
  const words = useMemoryWords();
  if (
    state.at === "refused" &&
    state.error instanceof ApiFailed &&
    state.error.code === "ERR_STALE_BASE"
  )
    return <Notice role="alert" tone="warn" sign="ask" title={words.act.changed} />;
  return <Outcome state={state} />;
}
