/**
 * The first screen's four answers (plan §14): the project and branch, what the agent may do, what it does or waits for, and what proves the
 * last result; and when the conversation last changed. Each one is read from the computer's own records; nothing is guessed on the phone.
 */
import type { RunList, SessionList } from "@harness/bff/wire";
import { exposedName } from "../ui/text.ts";
import { timeIn, useLive } from "./context.ts";
import { State } from "./icons.tsx";
import { usePolled } from "./poll.ts";
import { doingOf, proofIn, useRun } from "./proof.tsx";

const LOOK_EVERY_MS = 10_000;

export function Overview() {
  const { words, language } = useLive();
  const listed = usePolled<SessionList>("/sessions?limit=1", LOOK_EVERY_MS);
  const session = listed.data?.sessions[0];
  const runs = usePolled<RunList>(
    session === undefined
      ? null
      : `/runs?session_id=${encodeURIComponent(session.session_id)}&limit=1`,
    LOOK_EVERY_MS,
  );
  const newest = runs.data?.runs[0];
  const run = useRun(newest?.run_id ?? null);
  const proof = run.data === undefined ? null : proofIn(run.data, words);
  const hasNone = runs.data !== undefined && newest === undefined;

  return (
    <section aria-labelledby="first-title" className="card">
      <h2 id="first-title">{words.firstTitle}</h2>
      {listed.data === undefined ? (
        <p className="help">
          {listed.failure === undefined ? words.firstLoading : words.statusFailed}
        </p>
      ) : null}
      {listed.data !== undefined && session === undefined ? (
        <p className="help">{words.firstNoSession}</p>
      ) : null}
      {session !== undefined ? (
        <dl>
          <dt>{words.firstProject}</dt>
          <dd>
            {exposedName(session.project_id ?? "")} ·{" "}
            {session.git_branch ? exposedName(session.git_branch) : words.firstBranchNone}
          </dd>
          <dt>{words.firstMay}</dt>
          <dd>{words.modes[session.mode]}</dd>
          <dt>{words.firstWorks}</dt>
          <dd>
            {hasNone
              ? words.noRunYet
              : run.data === undefined
                ? words.firstLoading
                : doingOf(run.data, words)}
          </dd>
          <dt>{words.firstProof}</dt>
          <dd>
            {hasNone ? (
              words.noRunYet
            ) : proof === null ? (
              words.firstLoading
            ) : (
              <State sign={proof.sign}>{proof.text}</State>
            )}
          </dd>
          <dt>{words.firstLast}</dt>
          <dd>
            <time dateTime={session.updated_at}>{timeIn(language, session.updated_at)}</time> ·{" "}
            {words.statuses[session.status]}
          </dd>
        </dl>
      ) : null}
    </section>
  );
}
