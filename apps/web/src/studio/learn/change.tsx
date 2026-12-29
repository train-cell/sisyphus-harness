/**
 * Before and after of one change (plan §11.4 "Evolution lab", §10.3): the numbers with it and without it, what the tests and the critic say,
 * its lines, and its way step by step. "Not decided" is an answer like the others. Without a change in the address it is the list to choose from.
 */
import {
  type AnyChange,
  type CandidateView,
  type ChangeQueue,
  isDamaged,
  isLesson,
  type SiteChangeFile,
} from "@harness/bff/wire";
import { idOf, whatOf } from "@harness/cli/history/about";
import { codeText, reasonText } from "@harness/cli/history/reasons";
import type { Proposal, RolloutStory } from "@harness/protocol";
import type { ReactNode } from "react";
import { ApiFailed } from "../../api/client.ts";
import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { useFormat } from "../../ui/format.ts";
import { useLayout } from "../../ui/layout.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Part } from "../../ui/page.tsx";
import { Fact, Facts, LinkButton, Notice, State } from "../../ui/parts.tsx";
import { exposed } from "../../ui/text.ts";
import { useWords } from "../../words/index.ts";
import { BeforeAfter } from "./before-after.tsx";
import { ChangeLine, ChangeState, linesPath, OlderChanges, useChanges } from "./change-line.tsx";
import { useChangeWords } from "./change-words.ts";
import {
  type Comparison,
  comparisonsOf,
  isRecorded,
  type Tries,
  useRunsOf,
  useSides,
} from "./comparisons.ts";
import { Checks, Critic, checkOf, type Decision, TOO_FEW, useNumbers } from "./evidence.tsx";
import { LearnPage } from "./head.tsx";
import { FileLines } from "./lines.tsx";
import { Report } from "./report.tsx";
import { TakeBack } from "./take-back.tsx";
import { useLearnWords } from "./words.ts";

/** A change goes on while the page is open, and the page follows it. */
const LOOK_AGAIN_MS = 10_000;

export default function ChangePage({ rest: [id] }: PageProps) {
  return id === undefined ? <Choice /> : <One id={id} />;
}

function One({ id }: { id: string }) {
  const words = useLearnWords().change;
  const view = useRead<CandidateView>(`/evolve/candidates/${encodeURIComponent(id)}`, {
    every: LOOK_AGAIN_MS,
  });
  const part = view.data?.story.artifact_id;
  const queue = useRead<ChangeQueue>(
    part === undefined ? null : `/evolve/queue?artifact_id=${encodeURIComponent(part)}&limit=200`,
    { every: LOOK_AGAIN_MS },
  );
  if (view.error instanceof ApiFailed && view.error.status === 404)
    return (
      <LearnPage path="/learn/change">
        <Empty title={words.unknown}>
          <p>{words.unknownAbout}</p>
          <LinkButton to="/learn/change">{words.choose}</LinkButton>
        </Empty>
      </LearnPage>
    );
  return (
    <LearnPage path="/learn/change">
      <Loaded found={view}>
        {(seen) => (
          <Loaded found={queue}>
            {({ items, unreadable }) => {
              const one = [...items, ...unreadable].find((other) => idOf(other) === id);
              return one === undefined ? (
                <Empty title={words.unknown}>
                  <p>{words.tooOld}</p>
                </Empty>
              ) : (
                <Whole one={one} view={seen} />
              );
            }}
          </Loaded>
        )}
      </Loaded>
    </LearnPage>
  );
}

function Whole({
  one,
  view: { decision, story, standing },
}: {
  one: AnyChange;
  view: CandidateView;
}) {
  const words = useLearnWords().change;
  const changeWords = useChangeWords();
  const language = useLayout((layout) => layout.language);
  const lines = useRead<{ files: readonly SiteChangeFile[] }>(linesPath(idOf(one)));
  return (
    <>
      <section aria-labelledby="change" className="space-y-4">
        <h2 id="change" className="text-xl font-semibold">
          {exposed(whatOf(one, changeWords))}
        </h2>
        <Facts>
          <Fact name={changeWords.state}>
            <ChangeState status={standing} />
          </Fact>
          {story.reason !== null && (
            <Fact name={changeWords.reason}>{exposed(reasonText(story.reason, language))}</Fact>
          )}
          {!isDamaged(one) && <Fact name={changeWords.why}>{exposed(one.contract.weakness)}</Fact>}
          <Fact name={changeWords.part}>
            <code className="break-all">{story.artifact_id}</code>
          </Fact>
        </Facts>
        {story.is_damaged && <Notice tone="warn" sign="warn" title={changeWords.damaged} />}
        <InShort one={one} decision={decision} />
        <div className="flex flex-wrap gap-3">
          {standing === "awaiting_approval" && (
            <LinkButton to="/learn/approve">{words.toApprove}</LinkButton>
          )}
          <TakeBack one={one} />
        </div>
      </section>
      {!isDamaged(one) && !isLesson(one) && <Numbers one={one} decision={decision} story={story} />}
      {decision !== null && (
        <>
          <Part title={words.checks}>
            <Checks decision={decision} />
          </Part>
          <Part title={words.critic}>
            <Critic decision={decision} />
          </Part>
        </>
      )}
      {story.artifact_type === "core_code" && decision !== null && <Report id={idOf(one)} />}
      <Part title={words.lines}>
        <Loaded found={lines}>{({ files }) => <FileLines files={files} />}</Loaded>
      </Part>
      <Part title={words.steps}>
        <Steps one={one} story={story} />
      </Part>
    </>
  );
}

/** What all of it means, for somebody who knows no statistics. */
function InShort({ one, decision }: { one: AnyChange; decision: Decision | null }) {
  const words = useLearnWords().change;
  const changeWords = useChangeWords();
  const numberOf = useNumbers();
  if (isLesson(one)) return <p>{changeWords.lesson}</p>;
  if (decision === null) return <p>{changeWords.notChecked}</p>;
  const few = decision.checks.filter(({ code, state }) => state === "open" && code === TOO_FEW);
  return (
    <div className="space-y-1">
      <p className="font-medium">{words.verdict[decision.decision]}</p>
      <p className="text-secondary">{words.verdictAbout[decision.decision]}</p>
      {few.map((check) => (
        <p key={check.check}>{numberOf(check, decision)}</p>
      ))}
    </div>
  );
}

/** The two versions side by side: in the trial of the gate, and in the conversations of the person. */
function Numbers({
  one,
  decision,
  story,
}: {
  one: Proposal;
  decision: Decision | null;
  story: RolloutStory;
}) {
  const words = useLearnWords().change;
  const { runs, error, refetch } = useRunsOf(one.candidate.candidate_id, one.candidate.created_at);
  const look = story.way?.look ?? null;
  const talks: readonly Comparison[] =
    look === null
      ? []
      : [
          {
            name: words.yourTalks,
            isRecording: false,
            before: { solved: look.old.sessions - look.old.unsolved, of: look.old.sessions },
            after: { solved: look.new.sessions - look.new.unsolved, of: look.new.sessions },
          },
        ];
  return (
    <Part title={words.numbers} about={words.numbersAbout}>
      {/* What the person's own conversations have shown does not wait for the runs of the trial. */}
      {talks.map((comparison) => (
        <BeforeAfter key={comparison.name} comparison={comparison} />
      ))}
      <Loaded found={{ data: runs, error, refetch }}>
        {(known) => (
          <>
            {known.length === 0 && talks.length === 0 && (
              <Empty title={words.noNumbers}>
                <p>{words.noNumbersAbout}</p>
              </Empty>
            )}
            <div className="space-y-8 empty:hidden">
              {comparisonsOf(known).map((comparison) => (
                <BeforeAfter key={comparison.name} comparison={comparison} />
              ))}
            </div>
            <Badges runs={known} decision={decision} />
          </>
        )}
      </Loaded>
    </Part>
  );
}

/** Five things that a person asks about each change. What no test has measured says so and is never a zero. */
function Badges({
  runs,
  decision,
}: {
  runs: Parameters<typeof useSides>[0];
  decision: Decision | null;
}) {
  const words = useLearnWords().change;
  const measures = useLearnWords().measures;
  const { checks, compare } = useLearnWords();
  const usual = useWords();
  const format = useFormat();
  // A recording says nothing about the model, so it counts only when there is nothing else, and then its numbers say what they are.
  const real = runs.filter((run) => !isRecorded(run));
  const found = useSides(real.length === 0 ? runs : real);
  const sides = typeof found === "string" ? undefined : found;
  const share = (tries: Tries | null | undefined) =>
    tries == null || tries.of === 0 ? null : format.percent(tries.solved / tries.of);
  const amount = (tokens: number | null | undefined) =>
    tokens == null ? null : format.number(Math.round(tokens));
  const both = (before: string | null, after: string | null): ReactNode => {
    if (typeof found === "string") return found === "unread" ? words.unread : usual.loading;
    if (before === null || after === null) return measures.notMeasured;
    const said = words.fromTo(before, after);
    return real.length === 0 ? compare.recording(said) : said;
  };
  const regression = checkOf(decision, "regression");
  return (
    <Facts>
      <Fact name={words.regression}>
        {regression === undefined || regression.state === "not_needed" ? (
          measures.notMeasured
        ) : (
          <State
            sign={
              regression.state === "passed"
                ? "check"
                : regression.state === "failed"
                  ? "cross"
                  : "ask"
            }
            tone={
              regression.state === "passed"
                ? "good"
                : regression.state === "failed"
                  ? "bad"
                  : "warn"
            }
          >
            {checks.states[regression.state]}
          </State>
        )}
      </Fact>
      <Fact name={words.firstTry}>
        {both(share(sides?.before.firstTry), share(sides?.after.firstTry))}
      </Fact>
      <Fact name={words.tokens}>
        {both(amount(sides?.before.tokens), amount(sides?.after.tokens))}
      </Fact>
      <Fact name={words.greekHits}>{measures.notMeasured}</Fact>
      <Fact name={words.countingError}>{measures.notMeasured}</Fact>
    </Facts>
  );
}

/** Its way, step by step, as the kernel has written it down. */
function Steps({
  one,
  story: { way, status, reason, watched },
}: {
  one: AnyChange;
  story: RolloutStory;
}) {
  const words = useLearnWords().change;
  const changeWords = useChangeWords();
  const language = useLayout((layout) => layout.language);
  const format = useFormat();
  const look = way?.look ?? null;
  const isOver = ["rejected", "undecided", "rolled_back"].includes(status);
  const steps: { at: string | null; what: string; more?: string }[] = [
    ...(isDamaged(one) ? [] : [{ at: one.candidate.created_at, what: words.proposed }]),
    ...(way?.approved_at == null
      ? []
      : [{ at: way.approved_at, what: way.decided_by === "owner" ? words.byYou : words.byGate }]),
    ...(way?.shadow_at == null
      ? []
      : [
          {
            at: way.shadow_at,
            what: changeWords.states.shadow,
            more: [
              words.whileWatched,
              ...(watched.sessions === 0
                ? []
                : [
                    changeWords.watchedText(
                      watched.sessions,
                      watched.different,
                      watched.choices,
                      watched.errors,
                    ),
                  ]),
            ].join(" "),
          },
        ]),
    ...(way?.canary_at == null
      ? []
      : [
          {
            at: way.canary_at,
            what: changeWords.states.canary,
            more: [
              words.whileTried,
              ...(look === null
                ? []
                : [changeWords.triedText(look.new.sessions, look.old.sessions)]),
            ].join(" "),
          },
        ]),
    ...(way?.promoted_at == null
      ? []
      : [{ at: way.promoted_at, what: changeWords.states.promoted }]),
    ...(isOver
      ? [
          {
            at: isDamaged(one) ? null : one.candidate.updated_at,
            what: changeWords.states[status],
            ...(reason === null ? {} : { more: reasonText(reason, language) }),
          },
        ]
      : []),
  ];
  const against = look === null ? [] : [...look.safety, ...look.triggers.map(({ code }) => code)];
  return (
    <>
      <ol className="space-y-3 border-s border-strong ps-4">
        {steps.map(({ at, what, more }) => (
          <li key={what}>
            <p>{what}</p>
            {more !== undefined && <p className="text-sm text-secondary">{exposed(more)}</p>}
            {at !== null && <p className="text-sm text-muted">{format.time(at)}</p>}
          </li>
        ))}
      </ol>
      {against.length > 0 && (
        <ul className="space-y-1">
          {against.map((code) => (
            <li key={code}>
              <State sign="warn" tone="warn">
                {exposed(codeText(code, language) ?? code)}
              </State>
            </li>
          ))}
        </ul>
      )}
      {!isOver && status !== "promoted" && (
        <p className="text-secondary">{words.now(changeWords.states[status])}</p>
      )}
    </>
  );
}

function Choice() {
  const words = useLearnWords().change;
  const found = useChanges();
  return (
    <LearnPage path="/learn/change" about={words.about}>
      <Loaded found={found}>
        {(changes) =>
          changes.length === 0 ? (
            <Empty title={words.none}>
              <p>{words.noneAbout}</p>
            </Empty>
          ) : (
            <Part title={words.choose} about={words.chooseAbout}>
              <ul>
                {changes.map((one) => (
                  <ChangeLine key={idOf(one)} one={one} />
                ))}
              </ul>
              <OlderChanges found={found} />
            </Part>
          )
        }
      </Loaded>
    </LearnPage>
  );
}
