/**
 * The first page (plan §14). It answers four questions at once: which project and branch, what the agent may do, what it does or waits
 * for, and what proves the last result. Under them a person begins the next run.
 */
import type { RunList, RunView } from "@harness/bff/wire";
import { useId, useState } from "react";
import { useOpenApprovals } from "../../api/approvals.ts";
import { isSignedOut } from "../../api/client.ts";
import { useDaemon } from "../../api/daemon.ts";
import { useRead } from "../../api/read.ts";
import { useSession, useSigned } from "../../api/session.ts";
import { endOf, proofOf } from "../../run/proof.ts";
import { folderOf } from "../../run/record.ts";
import { Trouble } from "../../run/trouble.tsx";
import { go, isRunId, linkTo, runPath } from "../../ui/address.ts";
import { TASK } from "../../ui/draft.ts";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, CommandLine, LinkButton, State, Wrong } from "../../ui/parts.tsx";
import { exposed, exposedName, oneLine, plain } from "../../ui/text.ts";
import { useWords } from "../../words/index.ts";
import { FirstCard } from "../first/card.tsx";
import { Begin } from "./begin.tsx";
import { ENDED, isOfPerson, isOwn, OWN_RUNS, RunState } from "./listed.tsx";

const LOOK_AGAIN_MS = 3_000;

export default function Start() {
  const words = useWords();
  // Whoever comes to this page asks again on which branch the project is.
  useSession();
  const { project } = useSigned();
  const open = useRead<RunList>("/runs?limit=100&open=true", { every: LOOK_AGAIN_MS });
  const own = useRead<RunList>(OWN_RUNS, { every: LOOK_AGAIN_MS });
  return (
    <Page
      isWide
      title={project === null ? words.start.all : plain(project.name)}
      about={
        <>
          {project !== null && (
            <p>
              {project.branch === null
                ? words.start.noBranch
                : `${words.start.branch} ${plain(project.branch)}`}
            </p>
          )}
          <p>{words.start.may}</p>
        </>
      }
    >
      <FirstCard />
      <div className="grid gap-x-12 gap-y-10 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="min-w-0 space-y-10">
          <Reminders />
          <Waiting />
          <Part title={words.start.now}>
            <Loaded found={open}>{(list) => <Now list={list} />}</Loaded>
          </Part>
          <Next />
        </div>
        <div className="min-w-0 space-y-10">
          <Part title={words.start.proof}>
            <Loaded found={own}>{(list) => <Proof list={list} />}</Loaded>
          </Part>
          <OpenRun />
        </div>
      </div>
    </Page>
  );
}

function Now({ list }: { list: RunList }) {
  const words = useWords();
  const format = useFormat();
  // In an account of the harness nobody works, and it waits for nobody.
  const open = list.runs.filter(
    (run) => isOwn(run) && isOfPerson(run) && !run.is_account && !ENDED.has(run.state),
  );
  if (open.length === 0) return <p className="text-secondary">{words.start.nothing}</p>;
  return (
    <ul className="divide-y divide-subtle rounded-md border border-strong bg-surface">
      {open.map((run) => (
        <li key={run.run_id} className="space-y-1 p-4">
          <RunState run={run} />
          <p>
            <a
              {...linkTo(runPath(run.run_id))}
              className="line-clamp-2 font-medium underline-offset-4 hover:underline"
            >
              {oneLine(run.goal, 240)}
            </a>
          </p>
          <p className="text-sm text-secondary">
            {[
              ...(run.conversation === null ? [] : [oneLine(run.conversation, 80)]),
              plain(list.projects[run.project_id] ?? run.project_id),
              words.modes[run.mode][1],
              `${words.start.begun} ${format.time(run.created_at)}`,
            ].join(" · ")}
          </p>
        </li>
      ))}
    </ul>
  );
}

/** The newest run that has ended, with what the harness itself has checked. What the model says about its work does not stand here. */
function Proof({ list }: { list: RunList }) {
  const words = useWords();
  const format = useFormat();
  const last = list.runs.find((run) => isOwn(run) && ENDED.has(run.state));
  const found = useRead<RunView>(
    last === undefined ? null : `/runs/${encodeURIComponent(last.run_id)}`,
  );
  if (last === undefined) return <p className="text-secondary">{words.start.noProof}</p>;
  return (
    <div className="space-y-3 rounded-md border border-strong bg-surface p-4">
      <p className="line-clamp-3 font-medium">{oneLine(last.goal, 240)}</p>
      <Loaded found={found}>
        {({ run }) => {
          const { text, sign, tone } = endOf(run, words);
          const { passed, all } = proofOf(run);
          return (
            <>
              <p>
                <State sign={sign} tone={tone}>
                  {text}
                </State>
              </p>
              {/* One that has ended well without all of them says it already. */}
              {(run.state !== "succeeded" || (all > 0 && passed === all)) && (
                <p className="text-secondary">{words.start.proven(passed, all)}</p>
              )}
            </>
          );
        }}
      </Loaded>
      {/* The page is about one project, and the newest result can be of another one. */}
      <p className="text-sm text-secondary">
        {plain(list.projects[last.project_id] ?? last.project_id)} · {format.time(last.updated_at)}
      </p>
      <LinkButton to={runPath(last.run_id)}>{words.start.see}</LinkButton>
    </div>
  );
}

/** What the reminders without a channel have said since yesterday. A page that cannot read it says nothing: the page of away mode does. */
function Reminders() {
  const words = useWords();
  const said = useDaemon().data?.scheduler.said ?? [];
  if (said.length === 0) return null;
  return (
    <Part title={words.start.reminders}>
      <ul className="divide-y divide-subtle rounded-md border border-strong bg-surface">
        {said.map(({ job_id, text, at }) => (
          <li key={`${job_id} ${at.utc}`} className="space-y-1 p-4">
            <p className="break-words font-medium">{exposed(text)}</p>
            <p className="text-sm text-secondary">{at.local}</p>
          </li>
        ))}
      </ul>
    </Part>
  );
}

function Next() {
  const words = useWords();
  return (
    <Part title={words.start.title}>
      <Begin draft={TASK} onBegun={(runId) => go(runPath(runId))} />
    </Part>
  );
}

function Waiting() {
  const words = useWords();
  const format = useFormat();
  const { command } = useSigned();
  const { data, error, refetch } = useOpenApprovals();
  return (
    <section aria-labelledby="waiting" className="space-y-3">
      <h2 id="waiting" className="text-lg font-semibold">
        {words.start.questions}
      </h2>
      {data === undefined && error === null && <p>{words.loading}</p>}
      {error !== null && !isSignedOut(error) && (
        <Wrong error={error} onAgain={() => void refetch()} />
      )}
      {data !== undefined && <Trouble {...data} />}
      {data?.questions.length === 0 && data.fault === null && (
        <p className="text-secondary">{words.start.noQuestions}</p>
      )}
      <ul className="space-y-3">
        {data?.questions.map(
          ({ approval_id, run_id, summary, payload, target, short_code, expires_at_utc }) => (
            <li
              key={approval_id}
              className="space-y-2 rounded-md border border-warn bg-surface p-4"
            >
              <p className="font-medium">
                <State sign="ask" tone="warn">
                  <span className="line-clamp-3 text-primary">
                    {exposed(words.askedAbout(summary))}
                  </span>
                </State>
              </p>
              <p className="text-sm text-secondary">
                {exposedName(folderOf({ payload, target }))}
                <br />
                {words.question.expires} {format.time(expires_at_utc)}
              </p>
              {run_id === undefined ? (
                <div className="text-sm text-secondary">
                  {words.start.inTerminal}{" "}
                  <CommandLine>{`${command} approve ${short_code}`}</CommandLine>
                </div>
              ) : (
                <LinkButton look="main" to={runPath(run_id)}>
                  {words.start.look}
                </LinkButton>
              )}
            </li>
          ),
        )}
      </ul>
    </section>
  );
}

function OpenRun() {
  const words = useWords();
  const id = useId();
  const [typed, setTyped] = useState("");
  const [isWrong, setWrong] = useState(false);
  return (
    <form
      noValidate
      aria-labelledby={`${id}-title`}
      onSubmit={(event) => {
        event.preventDefault();
        const wanted = typed.trim();
        if (isRunId(wanted)) go(runPath(wanted));
        else setWrong(true);
      }}
      className="space-y-3"
    >
      <h2 id={`${id}-title`} className="text-lg font-semibold">
        {words.start.openTitle}
      </h2>
      <div className="space-y-1.5">
        <label htmlFor={id} className="block font-medium">
          {words.start.run}
        </label>
        <div className="flex flex-wrap gap-2">
          <input
            id={id}
            type="text"
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
              setWrong(false);
            }}
            spellCheck={false}
            autoComplete="off"
            maxLength={128}
            aria-invalid={isWrong}
            aria-describedby={`${id}-hint ${id}-problem`}
            className="min-h-11 min-w-0 flex-1 basis-48 rounded-md border border-control bg-surface px-3 font-mono"
          />
          <Button type="submit">{words.start.open}</Button>
        </div>
        <p id={`${id}-hint`} className="text-sm text-muted">
          {words.start.runHint}
        </p>
        <p id={`${id}-problem`} role="alert" className="text-fail">
          {isWrong ? words.start.noRun : ""}
        </p>
      </div>
    </form>
  );
}
