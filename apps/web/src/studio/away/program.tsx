/**
 * The lasting program on the page of away mode (plan §13, point 5): whether it runs, which job ran last and how it ended, which comes next, and what
 * waits for the person. It is the same answer that `daemon status` gives in the terminal, and nothing is started or changed from here.
 */
import type { SiteDaemon, SiteNight, SiteNightStep } from "@harness/bff/wire";
import { useDaemon } from "../../api/daemon.ts";
import { useSigned } from "../../api/session.ts";
import { useFrameWords } from "../../app/words.ts";
import { useFormat } from "../../ui/format.ts";
import { useLayout } from "../../ui/layout.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { CommandLine, Fact, Facts, LinkButton, State } from "../../ui/parts.tsx";
import { exposed } from "../../ui/text.ts";
import { useAwayWords } from "./words.ts";

export function Program() {
  const words = useAwayWords();
  const found = useDaemon();
  return (
    <div className="max-w-prose space-y-4">
      <p className="text-secondary">{words.programAbout}</p>
      <Loaded found={found}>{(view) => <Shown view={view} />}</Loaded>
    </div>
  );
}

function Shown({ view }: { view: SiteDaemon }) {
  const words = useAwayWords();
  const format = useFormat();
  // The name of the program comes from the server, as every page that names a command does.
  const { command } = useSigned();
  const { at_work, last, next } = view.scheduler;
  return (
    <div className="space-y-4">
      {view.running ? (
        <State sign="dot" tone="good">
          {words.runs(format.time(view.since ?? ""))}
        </State>
      ) : (
        <div className="space-y-2">
          <State sign="dot" tone="quiet">
            {words.runsNot}
          </State>
          <p className="text-secondary">{words.startIt}</p>
          <CommandLine>{`${command} daemon start`}</CommandLine>
        </div>
      )}
      <Facts>
        {at_work.length > 0 && (
          <Fact name={words.atWork}>{at_work.map(({ name }) => exposed(name)).join(" · ")}</Fact>
        )}
        <Fact name={words.lastJob}>
          {last === null ? (
            words.noLast
          ) : (
            <span className="flex flex-wrap items-baseline gap-2">
              <span>
                {exposed(last.name)}: {last.status_text}, {last.at.local}
              </span>
              {last.run_path !== null && (
                <LinkButton to={last.run_path} isSmall>
                  {words.see}
                </LinkButton>
              )}
            </span>
          )}
        </Fact>
        <Fact name={words.nextJob}>{next === null ? words.noNext : <Next job={next} />}</Fact>
        <Fact name={words.night}>
          <Night night={view.nightly} />
        </Fact>
        {view.nightly.nights.length > 0 && (
          <Fact name={words.tried}>
            <Tried nights={view.nightly.nights} />
          </Fact>
        )}
        <Fact name={words.waits}>
          <Waiting waiting={view.waiting} />
        </Fact>
        {view.woken !== null && (
          <Fact name={words.afterSleep}>
            <span className="whitespace-pre-line">{exposed(view.woken.text)}</span>
          </Fact>
        )}
        {view.last_error !== null && (
          <Fact name={words.trouble}>
            {format.time(view.last_error.at)}, {exposed(view.last_error.words)} (
            <code>{view.last_error.code}</code>)
          </Fact>
        )}
      </Facts>
    </div>
  );
}

function Next({ job }: { job: NonNullable<SiteDaemon["scheduler"]["next"]> }) {
  const words = useAwayWords();
  const reasons: Readonly<Record<string, string>> = {
    ...useFrameWords().computer.reasons,
    away: words.waitsForAway,
  };
  return (
    <>
      {exposed(job.name)}, {job.at.local}
      {job.waits_for.length > 0 && (
        <State sign="pause" tone="warn">
          {words.nextWaits(job.waits_for.map((why) => reasons[why] ?? why).join(", "))}
        </State>
      )}
    </>
  );
}

function Night({ night }: { night: SiteDaemon["nightly"] }) {
  const words = useAwayWords();
  const format = useFormat();
  if (!night.on) return <>{words.nightOff}</>;
  const said = [
    ...(night.last_end === null ? [] : [words.nightEnded(format.time(night.last_end))]),
    night.next === null ? words.nightSoon : words.nightNext(format.time(night.next)),
    ...(night.failed.length === 0 ? [] : [words.nightFailed(night.failed.join(", "))]),
    ...(night.unfinished.length === 0 ? [] : [words.nightLeft(night.unfinished.join(", "))]),
  ];
  return <>{said.join(" · ")}</>;
}

/** What the harness has tried for itself in the last nights: the sentence of the engine, and each step with its time, its tokens and its end. */
function Tried({ nights }: { nights: readonly SiteNight[] }) {
  const words = useAwayWords();
  const language = useLayout(({ language }) => language);
  return (
    <ul className="space-y-3">
      {nights.map(({ night, said, curated, steps }) => (
        <li key={night} className="space-y-1">
          <p className="text-secondary">{words.triedNight(night)}</p>
          <p>{said[language] === "" ? words.triedStopped : exposed(said[language])}</p>
          {curated !== undefined && <p>{exposed(curated[language])}</p>}
          <ul className="text-secondary">
            {steps.map((step) => (
              <li key={`${step.what} ${step.about} ${step.began_utc}`}>
                <Step step={step} />
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

function Step({ step }: { step: SiteNightStep }) {
  const words = useAwayWords();
  const format = useFormat();
  const { what, about, part, seconds, attempts, tokens, cost_usd, result, why } = step;
  const end = words.triedEnd[result] ?? words.triedNone(result);
  const said = [
    `${words.triedWhat[what] ?? what} (${exposed(part ?? about)}): ${end}${why === null ? "" : `, ${exposed(why)}`}`,
    ...(seconds === null ? [] : [format.duration(seconds * 1000)]),
    ...(attempts === null ? [] : [words.triedAttempts(format.number(attempts))]),
    // Making a proposal asks no model as long as fixed rules write it.
    ...(what === "propose"
      ? []
      : [words.triedTokens(tokens === null ? null : format.number(tokens))]),
    ...(cost_usd === null || cost_usd === 0 ? [] : [format.money(cost_usd)]),
    ...(step.critic_is_another === false ? [words.triedSameCritic] : []),
  ];
  return <>{said.join(" · ")}</>;
}

function Waiting({ waiting }: { waiting: SiteDaemon["waiting"] }) {
  const words = useAwayWords();
  const { command } = useSigned();
  const { count, changes, deliveries, jobs } = waiting;
  if (count === 0) return <>{words.noneWaits}</>;
  const questions = count - changes.length - deliveries - jobs.length;
  const inReview = [
    ...(questions === 0 ? [] : [words.questions(questions)]),
    ...(changes.length === 0 ? [] : [words.changes(changes.length)]),
  ];
  return (
    <div className="space-y-2">
      {inReview.length > 0 && (
        <span className="flex flex-wrap items-baseline gap-2">
          <span>{inReview.join(" · ")}</span>
          <LinkButton to="/review" isSmall>
            {words.goToReview}
          </LinkButton>
        </span>
      )}
      {deliveries > 0 && (
        <>
          <p>{words.deliveries(deliveries)}</p>
          <CommandLine>{`${command} gateway questions`}</CommandLine>
        </>
      )}
      {jobs.length > 0 && (
        <span className="flex flex-wrap items-baseline gap-2">
          <span>
            {words.stuckJobs(jobs.length, jobs.map(({ name }) => exposed(name)).join(", "))}
          </span>
          <LinkButton to="/settings/jobs" isSmall>
            {words.goToJobs}
          </LinkButton>
        </span>
      )}
    </div>
  );
}
