/**
 * The first screen's four answers: the project and branch, what the agent may do, what works or waits, and when the session last
 * changed. Each one is read from the computer's own records; nothing is guessed on the phone.
 */
import type { Capabilities, SessionList } from "@harness/bff/wire";
import { useLive } from "./context.ts";
import { usePolled } from "./poll.ts";

const LOOK_EVERY_MS = 10_000;

export function Overview() {
  const { words, language } = useLive();
  const listed = usePolled<SessionList>("/sessions?limit=1", LOOK_EVERY_MS);
  const caps = usePolled<Capabilities>("/capabilities", LOOK_EVERY_MS);
  const session = listed.data?.sessions[0];

  return (
    <section aria-labelledby="first-title" className="card">
      <h2 id="first-title">{words.firstTitle}</h2>
      {listed.data === undefined ? <p className="help">{words.firstLoading}</p> : null}
      {listed.data !== undefined && session === undefined ? (
        <p className="help">{words.firstNoSession}</p>
      ) : null}
      {session !== undefined ? (
        <dl>
          <dt>{words.firstProject}</dt>
          <dd>
            {session.project_id} · {session.git_branch ?? words.firstBranchNone}
          </dd>
          <dt>{words.firstMay}</dt>
          <dd>{words.modes[session.mode]}</dd>
          <dt>{words.firstWorks}</dt>
          <dd>
            {caps.data !== undefined
              ? words.firstWorksCount(caps.data.available.length, caps.data.unavailable.length)
              : words.firstLoading}
          </dd>
          <dt>{words.firstLast}</dt>
          <dd>
            <time dateTime={session.updated_at}>
              {new Date(session.updated_at).toLocaleString(language === "el" ? "el-GR" : "en-GB")}
            </time>{" "}
            · {words.statuses[session.status]}
          </dd>
        </dl>
      ) : null}
    </section>
  );
}
