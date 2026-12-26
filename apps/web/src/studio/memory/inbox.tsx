/**
 * The confirmation inbox (plan §9.1, H7): the notes that wait for the person's yes. A note is confirmed or refused with the digest of the
 * text that was read. A note that changed since it was read is shown again, as it is now, and nothing is decided on the old text.
 */
import type { ContractTypes } from "@harness/protocol";
import { useState } from "react";
import { type Sent, useChange } from "../../api/change.ts";
import { ApiFailed } from "../../api/client.ts";
import { useList } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { ConsequenceButton, Outcome } from "../../ui/consequence.tsx";
import { Dialog } from "../../ui/dialog.tsx";
import { TextField } from "../../ui/fields.tsx";
import { useFormat } from "../../ui/format.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, Fact, Facts, Notice } from "../../ui/parts.tsx";
import { exposed, exposedName } from "../../ui/text.ts";
import { useWords } from "../../words/index.ts";
import { NoteText, useNote } from "./note-text.tsx";
import { useMemoryWords } from "./words.ts";

type Note = ContractTypes["NoteHeader"];

export default function Inbox(_: PageProps) {
  const words = useMemoryWords();
  const { project } = useSigned();
  const projectId = project?.id ?? null;
  const waiting = useList<Note>(
    projectId === null ? null : `/memory/probation?project_id=${encodeURIComponent(projectId)}`,
  );
  // What was decided is said here, because the row of the note goes away with the decision.
  const [told, setTold] = useState("");
  return (
    <Page title={words.inbox.title} about={words.inbox.about}>
      {projectId === null && <Notice tone="quiet" sign="dot" title={words.noProject} />}
      {projectId !== null && (
        <Loaded found={waiting}>
          {(notes) => (
            <Part title={words.inbox.waiting}>
              <p role="status" className="empty:hidden">
                {told}
              </p>
              {notes.length === 0 ? (
                <Empty sign="check" title={words.inbox.none}>
                  <p>{words.inbox.noneAbout}</p>
                </Empty>
              ) : (
                <ul className="space-y-3">
                  {notes.map((note) => (
                    <WaitingNote
                      key={note.note_id}
                      projectId={projectId}
                      note={note}
                      tell={setTold}
                    />
                  ))}
                </ul>
              )}
              {waiting.isMore && (
                <Button isBusy={waiting.isReadingMore} onClick={waiting.more}>
                  {words.inbox.more}
                </Button>
              )}
            </Part>
          )}
        </Loaded>
      )}
    </Page>
  );
}

function WaitingNote({
  projectId,
  note,
  tell,
}: {
  projectId: string;
  note: Note;
  tell: (said: string) => void;
}) {
  const words = useMemoryWords();
  const usual = useWords();
  const format = useFormat();
  const title = exposedName(note.title);
  const [isReading, setReading] = useState(false);
  const text = useNote(isReading ? projectId : null, note.rel_path);
  // The yes is for the text that is on the page. The list and the text are read apart, and the file can change between the two.
  const seen = isReading ? text.data?.note.content_sha256 : undefined;
  const content_sha256 = typeof seen === "string" ? seen : note.content_sha256;
  const confirm = useChange<{ content_sha256: string }, Note>({
    method: "POST",
    path: `/memory/probation/${encodeURIComponent(note.note_id)}/approve`,
    touches: ["/memory/"],
    onDone: () => tell(words.inbox.confirmedNamed(title)),
  });
  const refuse = useChange<{ content_sha256: string; reason: string }, Note>({
    method: "POST",
    path: `/memory/probation/${encodeURIComponent(note.note_id)}/reject`,
    touches: ["/memory/"],
    onDone: () => tell(words.inbox.refusedNamed(title)),
  });
  const [isRefusing, setRefusing] = useState(false);
  const [why, setWhy] = useState("");
  const [isEmpty, setEmpty] = useState(false);

  return (
    <li className="space-y-3 rounded-md border border-strong bg-surface p-4">
      <h3 className="font-semibold">{title}</h3>
      <Facts>
        <Fact name={words.source}>
          <code className="break-all">{exposedName(note.rel_path)}</code>
        </Fact>
        <Fact name={words.written}>{format.time(note.valid_from)}</Fact>
        <Fact name={words.layer}>{words.layers[note.layer] ?? note.layer}</Fact>
        {note.about !== null && note.about !== undefined && note.about !== "" && (
          <Fact name={words.inbox.subject}>{exposed(note.about)}</Fact>
        )}
      </Facts>
      <Button isSmall aria-expanded={isReading} onClick={() => setReading(!isReading)}>
        {words.read(title)}
      </Button>
      {isReading && <NoteText found={text} />}
      <div className="flex flex-wrap gap-2">
        <ConsequenceButton
          change={confirm}
          body={{ content_sha256 }}
          look="main"
          title={words.inbox.confirmTitle}
          about={words.inbox.confirmAbout}
          yes={words.inbox.confirmYes}
        >
          {words.inbox.confirm(title)}
        </ConsequenceButton>
        <Button onClick={() => setRefusing(true)}>{words.inbox.refuse(title)}</Button>
      </div>
      <Changed state={confirm.state} />
      <Dialog
        isOpen={isRefusing}
        title={words.inbox.refuseTitle}
        onClose={() => setRefusing(false)}
      >
        <p className="text-secondary">{words.inbox.refuseAbout}</p>
        <TextField
          label={words.inbox.why}
          value={why}
          onChange={setWhy}
          most={500}
          problem={isEmpty ? words.inbox.whyEmpty : null}
        />
        <Outcome state={refuse.state} />
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => setRefusing(false)}>{usual.sent.no}</Button>
          <Button
            look="danger"
            isBusy={refuse.state.at === "sending"}
            onClick={() => {
              const reason = why.trim();
              setEmpty(reason === "");
              if (reason === "") return;
              void refuse
                .send({ content_sha256, reason })
                .then((isDone) => isDone && setRefusing(false));
            }}
          >
            {words.inbox.refuseYes}
          </Button>
        </div>
      </Dialog>
      <Changed state={refuse.state} />
    </li>
  );
}

/** A note that changed meanwhile is not decided on: the page reads it again and says so. */
function Changed({ state }: { state: Sent<unknown> }) {
  const words = useMemoryWords();
  if (state.at !== "refused" || !(state.error instanceof ApiFailed)) return null;
  if (state.error.code !== "ERR_STALE_BASE") return null;
  return <Notice role="alert" tone="warn" sign="ask" title={words.inbox.changed} />;
}
