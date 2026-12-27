/**
 * What waits for the person (plan §7.4, §10.3, H13 "Review flow"). Everything that a yes is about stands before the button: what the change
 * may do, its lines, its tests, the critic, what it has cost and how long it waits. The yes counts for exactly this version, and nothing
 * here is called accepted before the kernel has said so.
 */
import {
  type AnyChange,
  type CandidateView,
  type ChangeQueue,
  isDamaged,
  isLesson,
  type SiteChangeFile,
} from "@harness/bff/wire";
import {
  afterYes,
  expectedOf,
  idOf,
  OWNER_NO,
  shortChange,
  whatOf,
} from "@harness/cli/history/about";
import { reasonText } from "@harness/cli/history/reasons";
import type { Proposal, RolloutStory } from "@harness/protocol";
import { useState } from "react";
import { type Sent, useChange } from "../../api/change.ts";
import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { ConsequenceButton } from "../../ui/consequence.tsx";
import { TextField } from "../../ui/fields.tsx";
import { useLayout } from "../../ui/layout.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Part } from "../../ui/page.tsx";
import { Fact, Facts, Notice, State } from "../../ui/parts.tsx";
import { exposed } from "../../ui/text.ts";
import { ChangeLine, linesPath } from "./change-line.tsx";
import { useChangeWords } from "./change-words.ts";
import { Checks, Critic, checkOf, type Decision, useWhy } from "./evidence.tsx";
import { LearnPage } from "./head.tsx";
import { useKept } from "./kept.ts";
import { FileLines } from "./lines.tsx";
import { useMoney } from "./measures.tsx";
import { useLearnWords } from "./words.ts";

/** A change can move on by itself or in another window, so the page looks again. */
const LOOK_AGAIN_MS = 10_000;
const MOST = 200;
const TOUCHES = ["/evolve/", "/killswitch"];

export default function Approve(_: PageProps) {
  const words = useLearnWords().approve;
  const found = useRead<ChangeQueue>(`/evolve/queue?status=awaiting_approval&limit=${MOST}`, {
    every: LOOK_AGAIN_MS,
  });
  return (
    <LearnPage path="/learn/approve" about={words.about}>
      <Loaded found={found}>{(queue) => <Waiting queue={queue} />}</Loaded>
    </LearnPage>
  );
}

function Waiting({ queue: { items, unreadable, has_more } }: { queue: ChangeQueue }) {
  const words = useLearnWords().approve;
  const waiting: readonly AnyChange[] = [...items, ...unreadable];
  const { all, keep } = useKept(waiting, idOf);
  return (
    <>
      {waiting.length === 0 && (
        <Empty sign="check" title={words.none}>
          <p>{words.noneAbout}</p>
        </Empty>
      )}
      {all.length > 0 && (
        <Part title={words.list}>
          <ul>
            {all.map(({ one, isHere }) => (
              <Question key={idOf(one)} one={one} waits={isHere} keep={() => keep(one)} />
            ))}
          </ul>
          {has_more && <p className="text-secondary">{words.more(MOST)}</p>}
        </Part>
      )}
    </>
  );
}

function Question({ one, waits, keep }: { one: AnyChange; waits: boolean; keep: () => void }) {
  const words = useLearnWords().approve;
  const id = encodeURIComponent(idOf(one));
  const yes = useChange<{ candidate_sha256: string }, RolloutStory>({
    method: "POST",
    path: `/evolve/candidates/${id}/approve`,
    touches: TOUCHES,
  });
  const no = useChange<{ reason: string }, { candidate: { status: string } }>({
    method: "POST",
    path: `/evolve/candidates/${id}/reject`,
    touches: TOUCHES,
  });
  const lines = useRead<{ files: readonly SiteChangeFile[] }>(linesPath(idOf(one)));
  const view = useRead<CandidateView>(`/evolve/candidates/${id}`);
  const [isAsking, setAsking] = useState(false);
  const isAnswered = yes.state.at === "done" || no.state.at === "done";
  // A window that is open stays, also when the change moves on meanwhile: whoever reads it hears how it stands. The same holds for an
  // answer that got lost, because the same press asks for it once more.
  const asks =
    !isAnswered &&
    (waits || isAsking || [yes.state.at, no.state.at].some((at) => at === "uncertain"));
  const opened = {
    onOpen: () => {
      keep();
      setAsking(true);
    },
    onClose: () => setAsking(false),
  };
  // Nobody can say yes to what they could not read: a damaged record, or lines that did not come. For a lesson the yes is the only test
  // there is, so each of its lines has to stand here.
  const hasLines =
    lines.data !== undefined &&
    (isDamaged(one) || !isLesson(one) || lines.data.files.every(isShown));
  const isWhole = !isDamaged(one) && hasLines && view.data?.story.is_damaged === false;
  return (
    <ChangeLine one={one} {...(waits ? {} : { status: view.data?.standing })}>
      {!isAnswered && !isDamaged(one) && (
        <>
          <Loaded found={view}>
            {({ decision }) => <Evidence one={one} decision={decision} />}
          </Loaded>
          <Loaded found={lines}>
            {({ files }) => (
              <div className="space-y-2">
                <h4 className="font-semibold">{isLesson(one) ? words.lessonLines : words.lines}</h4>
                <FileLines files={files} of={shortChange(idOf(one))} />
              </div>
            )}
          </Loaded>
        </>
      )}
      <Answers yes={yes.state} no={no.state} one={one} view={view.data} />
      {asks && (
        <div className="flex flex-wrap items-start gap-3">
          {isWhole && (
            <Yes one={one} change={yes} opened={opened} files={lines.data?.files ?? []} />
          )}
          <No one={one} change={no} opened={opened} />
        </div>
      )}
      {waits && (isDamaged(one) || view.data?.story.is_damaged === true) && !isAnswered && (
        <p className="text-secondary">{words.onlyNo}</p>
      )}
      {waits && !isDamaged(one) && !isAnswered && lines.isError && (
        <p className="text-secondary">{words.noLines}</p>
      )}
      {waits && !isAnswered && lines.data !== undefined && !hasLines && (
        <p className="text-secondary">{words.notAllLines}</p>
      )}
    </ChangeLine>
  );
}

/** Every line of the file stands on the page. */
const isShown = ({ lines, missing, why }: SiteChangeFile): boolean =>
  missing === 0 && (lines.length > 0 || why === null);

/** What the change may do, what the tests and the critic say, what it has cost and how long it waits. */
function Evidence({ one, decision }: { one: Proposal; decision: Decision | null }) {
  const words = useLearnWords().approve;
  const changeWords = useChangeWords();
  const language = useLayout((layout) => layout.language);
  const money = useMoney();
  const { candidate, contract, economics } = one;
  const expected = expectedOf(one, language, changeWords);
  return (
    <>
      <Facts>
        <Fact name={changeWords.why}>{exposed(contract.weakness)}</Fact>
        {expected.length > 0 && <Fact name={changeWords.expected}>{expected.join(", ")}</Fact>}
        <Fact name={words.rights}>
          <Rights one={one} decision={decision} />
        </Fact>
        <Fact name={words.cost}>
          {words.three(
            money.count(economics.trial_cost_tokens),
            money.plain(economics.trial_cost_usd),
            money.count(economics.trial_cost_minutes),
          )}
        </Fact>
        <Fact name={words.ends}>{words.endsNever}</Fact>
        {candidate.trust_ring === "ring_1" && (
          <Fact name={words.folder}>
            <p>{words.nothingMerged}</p>
            <code className="break-all">store/prs/{candidate.candidate_id}/</code>
          </Fact>
        )}
      </Facts>
      {isLesson(one) ? (
        <p className="text-secondary">{changeWords.lesson}</p>
      ) : decision === null ? (
        <p className="text-secondary">{changeWords.notChecked}</p>
      ) : (
        <>
          <div className="space-y-2">
            <h4 className="font-semibold">{words.tests}</h4>
            <Checks decision={decision} />
          </div>
          <div className="space-y-2">
            <h4 className="font-semibold">{words.critic}</h4>
            <Critic decision={decision} />
          </div>
        </>
      )}
    </>
  );
}

/** What it may touch, and whether it asks for more than its part had. The gate has compared that, and nothing here guesses it. */
function Rights({ one: { candidate }, decision }: { one: Proposal; decision: Decision | null }) {
  const words = useLearnWords().approve;
  const why = useWhy();
  const rights = checkOf(decision, "rights");
  const said =
    candidate.trust_ring === "ring_2a" && rights === undefined
      ? ""
      : rights === undefined || rights.state === "open"
        ? words.rightsOpen
        : rights.state === "failed"
          ? why(rights)
          : words.noNewRights;
  return `${words.rings[candidate.trust_ring] ?? candidate.trust_ring} ${said}`.trim();
}

/** What the page does when the window of a question opens and closes. */
interface Opened {
  readonly onOpen: () => void;
  readonly onClose: () => void;
}

/** The states of a change whose yes the kernel has written down. */
const TAKEN: readonly RolloutStory["status"][] = ["approved", "shadow", "canary", "promoted"];

/** The states that a change does not leave any more. */
const ENDED: readonly CandidateView["standing"][] = ["rejected", "undecided", "rolled_back"];

/** What the kernel has answered. A yes that came too late, and one that another window was faster than, say how the change stands now. */
function Answers({
  yes,
  no,
  one,
  view,
}: {
  yes: Sent<RolloutStory>;
  no: Sent<unknown>;
  one: AnyChange;
  /** How the change stands, as it was read after the answer. */
  view: CandidateView | undefined;
}) {
  const words = useLearnWords().approve;
  const changeWords = useChangeWords();
  if (yes.at === "done") {
    const { status, reason } = yes.answer;
    if (!TAKEN.includes(status))
      return (
        <div role="alert">
          <NotCounted status={changeWords.states[status]} reason={reason} />
        </div>
      );
    // A press that was repeated gets the answer of the first time. The change can have been taken back since, and then nothing goes on.
    if (view !== undefined && ENDED.includes(view.standing))
      return (
        <div role="alert">
          <NotCounted
            title={words.movedSince}
            status={changeWords.states[view.standing]}
            reason={view.story.reason}
          />
        </div>
      );
    return (
      <div role="status" className="space-y-1">
        <State sign="check" tone="good">
          {words.accepted}
        </State>
        <p>{afterYes(yes.answer, changeWords)}</p>
      </div>
    );
  }
  if (no.at === "done")
    return (
      <div role="status">
        <State sign="check" tone="good">
          {words.refused}
        </State>
      </div>
    );
  return yes.at === "refused" || no.at === "refused" ? <NowAt one={one} /> : null;
}

/** The answer did not count. Where the change stands now comes from the kernel, not from what this page remembers. */
function NowAt({ one }: { one: AnyChange }) {
  const { states } = useChangeWords();
  const { data } = useRead<CandidateView>(`/evolve/candidates/${encodeURIComponent(idOf(one))}`);
  if (data === undefined) return null;
  return <NotCounted status={states[data.standing]} reason={data.story.reason} />;
}

function NotCounted({
  status,
  reason,
  title,
}: {
  status: string;
  reason: string | null;
  title?: string;
}) {
  const words = useLearnWords().approve;
  const language = useLayout((layout) => layout.language);
  return (
    <Notice tone="warn" sign="ask" title={title ?? words.notCounted}>
      <p>{words.standsNow(status)}</p>
      {reason !== null && <p>{exposed(reasonText(reason, language))}</p>}
    </Notice>
  );
}

function Yes({
  one,
  change,
  opened,
  files,
}: {
  one: Proposal;
  change: ReturnType<typeof useChange<{ candidate_sha256: string }, RolloutStory>>;
  opened: Opened;
  files: readonly SiteChangeFile[];
}) {
  const words = useLearnWords().approve;
  const changeWords = useChangeWords();
  const { artifact_id, candidate_sha256, candidate_id, trust_ring } = one.candidate;
  const isCore = trust_ring === "ring_1";
  const [ask, title, about] = isCore
    ? [words.yesVersion, words.askVersion, changeWords.mergeIt(candidate_id)]
    : isLesson(one)
      ? [words.yesLesson, changeWords.askYes, changeWords.inUseNow]
      : [words.yesTry, words.askTry, changeWords.goesOn];
  return (
    <ConsequenceButton
      {...opened}
      change={change}
      body={{ candidate_sha256 }}
      sign="check"
      title={title}
      about={
        <>
          <p className="font-medium text-primary">{exposed(whatOf(one, changeWords))}</p>
          <p>{about}</p>
          {files.every(isShown) ? (
            <p>{words.thisVersion}</p>
          ) : (
            <div>
              <p>{words.notAllHere}</p>
              <code className="break-all">
                store/artifacts/{artifact_id}/versions/{candidate_sha256}/
              </code>
            </div>
          )}
          {change.state.at === "refused" && <NowAt one={one} />}
        </>
      }
      yes={ask}
    >
      {ask}
      <span className="sr-only">: {exposed(whatOf(one, changeWords))}</span>
    </ConsequenceButton>
  );
}

function No({
  one,
  change,
  opened,
}: {
  one: AnyChange;
  change: ReturnType<typeof useChange<{ reason: string }, { candidate: { status: string } }>>;
  opened: Opened;
}) {
  const words = useLearnWords().approve;
  const changeWords = useChangeWords();
  const [why, setWhy] = useState("");
  return (
    <ConsequenceButton
      {...opened}
      change={change}
      body={{ reason: why.trim() === "" ? OWNER_NO : why.trim() }}
      look="danger"
      title={changeWords.askNo}
      about={
        <>
          <p className="font-medium text-primary">{exposed(whatOf(one, changeWords))}</p>
          <p>{words.noAbout}</p>
          <TextField label={words.whyNo} value={why} onChange={setWhy} most={400} />
          {change.state.at === "refused" && <NowAt one={one} />}
        </>
      }
      yes={words.no}
    >
      {words.no}
      <span className="sr-only">: {exposed(whatOf(one, changeWords))}</span>
    </ConsequenceButton>
  );
}
