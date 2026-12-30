/**
 * Everything that waits for a decision of the person, from all parts of the harness (plan H13 "Review"). Nothing is decided here: each
 * entry leads to the place where the whole evidence stands, because a yes belongs beside it.
 */
import type { Question } from "@harness/bff/wire";
import type { MethodResults } from "@harness/protocol";
import { useOpenApprovals } from "../../api/approvals.ts";
import { ApiFailed, isSignedOut } from "../../api/client.ts";
import { useList, useRead } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import { useStudioPages } from "../../app/organs.ts";
import { pageAt } from "../../app/page-entry.ts";
import { folderOf } from "../../run/record.ts";
import { Trouble } from "../../run/trouble.tsx";
import { changePath, questionPath } from "../../ui/address.ts";
import { useFormat } from "../../ui/format.ts";
import { useNow } from "../../ui/hooks.ts";
import type { Sign } from "../../ui/icons.tsx";
import { Empty, type Found, Loaded, Partial } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, CommandLine, LinkButton, State, Wrong } from "../../ui/parts.tsx";
import { exposed, exposedName, oneLine } from "../../ui/text.ts";
import { useWords, type Words } from "../../words/index.ts";
import { useReviewWords } from "./words.ts";

type Proposals = MethodResults["promotion.candidates"];
type Notes = MethodResults["memory.list_probation"];

/** A change of the harness of which only the question has come: it says no more about it. */
const CHANGE = "harness_change";

/** The larger the consequence, the earlier it stands: outside of the computer, the project, the harness itself, one command, a note. */
const ORDER: readonly string[] = [
  "external_action",
  "worktree_merge",
  "ring_1",
  CHANGE,
  "ring_2b",
  "tool_exec",
  "screenshot",
  "ring_2a",
  "note",
];
const SIGNS: Readonly<Record<string, Sign>> = {
  external_action: "outside",
  worktree_merge: "files",
  tool_exec: "command",
  screenshot: "side",
  note: "text",
};

interface Waiting {
  readonly id: string;
  readonly kind: string;
  /** What would happen, in the words of whoever asks. Signs that nobody sees are written out. */
  readonly what: string;
  readonly about: string;
  readonly ends: string | null;
  readonly to: string;
  /** For what has no page here. */
  readonly inTerminal: string;
}

/** What this page does not know may be anything, so it stands first. */
const weightOf = (kind: string): number => ORDER.indexOf(kind);
const endOf = ({ ends }: Waiting): number => (ends === null ? Infinity : Date.parse(ends));

const inOrder = (all: readonly Waiting[]): readonly Waiting[] =>
  [...all].sort((a, b) => weightOf(a.kind) - weightOf(b.kind) || endOf(a) - endOf(b));

const LOOK_AGAIN_MS = 10_000;

export default function Review() {
  const words = useReviewWords();
  const usual = useWords();
  const { project } = useSigned();
  const questions = useOpenApprovals();
  const changes = useRead<Proposals>("/evolve/queue?status=awaiting_approval&limit=200", {
    every: LOOK_AGAIN_MS,
  });
  const notes = useList<Notes["items"][number]>(
    project === null ? null : `/memory/probation?project_id=${encodeURIComponent(project.id)}`,
  );

  // A change that went out as a question, for example to a phone, stands here as the change that it is, and only once.
  const seen = new Set(changes.data?.items.map(({ candidate }) => candidate.candidate_id));
  const isNew = ({ change_id }: Question) => change_id === null || !seen.has(change_id);
  const waiting = inOrder([
    ...(questions.data?.questions ?? []).filter(isNew).map((one) => ofQuestion(one, usual)),
    ...(changes.data?.items ?? []).map(ofHarness),
    ...(notes.data ?? []).map(ofMemory),
  ]);
  const others = [
    { title: words.noChanges, found: changes },
    ...(project === null ? [] : [{ title: words.noNotes, found: notes }]),
  ];
  // Until every list is there, nobody knows that nothing waits.
  const isWhole = others.every(({ found }) => found.data !== undefined || isAbsent(found.error));
  return (
    <Page title={words.title} about={words.about}>
      {questions.data !== undefined && <Trouble {...questions.data} />}
      <NotCome lists={others} />
      <Loaded found={questions}>
        {({ now }) =>
          waiting.length === 0 ? (
            isWhole ? (
              <Empty sign="check" title={words.none}>
                <p>{words.noneAbout}</p>
              </Empty>
            ) : (
              <p role="status">{others.some(hasFailed) ? "" : usual.loading}</p>
            )
          ) : (
            <Part title={words.list}>
              <ul className="space-y-3">
                {waiting.map((one) => (
                  <Entry key={one.id} waiting={one} now={now} />
                ))}
              </ul>
              {notes.isMore && (
                <Button isBusy={notes.isReadingMore} onClick={notes.more}>
                  {words.more}
                </Button>
              )}
            </Part>
          )
        }
      </Loaded>
      <Unreadable changes={changes.data?.unreadable ?? []} />
    </Page>
  );
}

const ofQuestion = (question: Question, words: Words): Waiting => ({
  id: question.approval_id,
  kind: question.change_id === null ? question.kind : CHANGE,
  what: exposed(words.askedAbout(question.summary)),
  about: exposedName(folderOf(question)),
  ends: question.expires_at_utc,
  to: questionPath(question) ?? "",
  inTerminal: `approve ${question.short_code}`,
});

const ofHarness = ({ candidate, contract }: Proposals["items"][number]): Waiting => ({
  id: candidate.candidate_id,
  kind: candidate.trust_ring,
  what: exposed(contract.change),
  about: exposed(contract.weakness),
  ends: null,
  to: changePath(candidate.candidate_id),
  inTerminal: `evolve show ${candidate.candidate_id}`,
});

const ofMemory = (note: Notes["items"][number]): Waiting => ({
  id: note.note_id,
  kind: "note",
  what: exposed(note.title),
  about: exposed(note.about ?? ""),
  ends: null,
  to: "/learn/memory/inbox",
  inTerminal: "tui",
});

function Entry({ waiting, now }: { waiting: Waiting; now: string }) {
  const words = useReviewWords();
  const format = useFormat();
  const { command } = useSigned();
  const pages = useStudioPages();
  const clock = useNow(waiting.ends !== null);
  // The clock of this browser can be wrong. What counts is how far it is from the one of the server.
  const left = endOf(waiting) - clock - (Date.parse(now) - Date.now());
  const isHere =
    waiting.to !== "" && (waiting.to.startsWith("/runs/") || pageAt(waiting.to, pages) !== null);
  return (
    <li className="space-y-3 rounded-md border border-strong bg-surface p-4">
      <p className="text-sm">
        <State sign={SIGNS[waiting.kind] ?? "ask"} tone="warn">
          {words.kinds[waiting.kind] ?? words.otherKind}
        </State>
      </p>
      <p className="line-clamp-4 font-medium whitespace-pre-wrap">{waiting.what}</p>
      {waiting.about !== "" && <p className="line-clamp-3 text-secondary">{waiting.about}</p>}
      {waiting.ends !== null && (
        <p className={`text-sm ${left < 60_000 ? "font-semibold text-warn" : "text-secondary"}`}>
          {left <= 0
            ? words.over
            : `${words.ends} ${format.time(waiting.ends)} (${words.left(format.duration(left))})`}
        </p>
      )}
      {isHere ? (
        <LinkButton to={waiting.to}>
          {words.look}
          <span className="sr-only">: {oneLine(waiting.what, 100)}</span>
        </LinkButton>
      ) : (
        <div className="text-sm text-secondary">
          {words.inTerminal} <CommandLine>{`${command} ${waiting.inTerminal}`}</CommandLine>
        </div>
      )}
    </li>
  );
}

interface List {
  readonly title: string;
  readonly found: Omit<Found<unknown>, "data"> & { readonly data?: unknown };
}

/** What this server does not have at all cannot wait for anybody. */
const isAbsent = (error: unknown) => error instanceof ApiFailed && error.status === 501;
const hasFailed = ({ found: { error } }: List) =>
  error !== null && !isSignedOut(error) && !isAbsent(error);

/** Lists that did not come. The others stand there, and the page names the ones that are missing. */
function NotCome({ lists }: { lists: readonly List[] }) {
  const failed = lists.filter(hasFailed);
  if (failed.length === 0) return null;
  return (
    <Partial>
      <div className="space-y-3">
        {failed.map(({ title, found: { error, refetch } }) => (
          <Wrong key={title} title={title} error={error} onAgain={() => void refetch()} />
        ))}
      </div>
    </Partial>
  );
}

function Unreadable({ changes }: { changes: Proposals["unreadable"] }) {
  const words = useReviewWords();
  const usual = useWords();
  const { command } = useSigned();
  if (changes.length === 0) return null;
  return (
    <Partial>
      <p>{words.unreadable}</p>
      <ul className="space-y-2">
        {changes.map(({ candidate_id, status }) => (
          <li key={candidate_id}>
            <CommandLine>{`${command} evolve show ${candidate_id}`}</CommandLine>
            <span className="sr-only">{usual.states[status] ?? status}</span>
          </li>
        ))}
      </ul>
    </Partial>
  );
}
