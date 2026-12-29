/**
 * Scheduled jobs (plan §13, H9, §14): the jobs that run by themselves at the times they are given. Each job shows its next moments on the
 * clock of its zone, its last run with a link to the run, the moments that were missed and what became of them, what it may do, and whether
 * it is paused. A new job is shown with its next moments before the yes, and saved only then. The commands that a run has left at work
 * in the background stand below them (`background.tsx`). While the lasting program does not work, the page says that nothing starts by itself.
 */
import type { SiteJob, SiteJobProposal, SiteJobRun } from "@harness/bff/wire";
import { useState } from "react";
import { useChange } from "../../api/change.ts";
import { change, isSignedOut } from "../../api/client.ts";
import { useDaemon } from "../../api/daemon.ts";
import { useList } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { ConsequenceButton } from "../../ui/consequence.tsx";
import { TextField } from "../../ui/fields.tsx";
import { useFormat } from "../../ui/format.ts";
import { useLayout } from "../../ui/layout.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import {
  Button,
  CommandLine,
  Fact,
  Facts,
  LinkButton,
  Notice,
  State,
  Wrong,
} from "../../ui/parts.tsx";
import { exposed } from "../../ui/text.ts";
import { useWords } from "../../words/index.ts";
import { Background } from "./background.tsx";
import { useSettingsWords } from "./words.ts";

/** The address of the list. The changes of a job name it, so that the list is read again after each one. */
const viewOf = (language: string): string => `/cron/view?language=${language}`;

/** The zone of this browser, which is the first one the form suggests. UTC when the browser does not say. */
const browserZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export default function JobsPage(_: PageProps) {
  const words = useSettingsWords();
  const language = useLayout(({ language }) => language);
  const found = useList<SiteJob>(viewOf(language));
  // The name of the program comes from the server, as every page that names a command does.
  const { command } = useSigned();
  const program = useDaemon();
  return (
    <Page title={words.jobs.title} about={words.jobs.about}>
      {program.data?.running === false && (
        <Notice tone="warn" sign="clock" title={words.jobs.noScheduler.title}>
          <p>{words.jobs.noScheduler.about}</p>
          <CommandLine>{`${command} daemon start`}</CommandLine>
        </Notice>
      )}
      <p className="text-secondary">{words.jobs.runsLine}</p>
      <div className="space-y-6">
        <Part title={words.jobs.listTitle}>
          <Loaded found={found}>
            {(jobs) =>
              jobs.length === 0 ? (
                <Empty sign="dot" title={words.jobs.none} />
              ) : (
                <ul className="space-y-3">
                  {jobs.map((job) => (
                    <JobRow key={job.job_id} job={job} />
                  ))}
                </ul>
              )
            }
          </Loaded>
          {found.isMore && (
            <Button isSmall isBusy={found.isReadingMore} onClick={found.more}>
              {words.jobs.more}
            </Button>
          )}
        </Part>
        <Part title={words.jobs.newJob} about={words.jobs.newAbout}>
          <NewJob />
        </Part>
        <Part title={words.background.title} about={words.background.about}>
          <Background />
        </Part>
      </div>
    </Page>
  );
}

function JobRow({ job }: { job: SiteJob }) {
  const words = useSettingsWords();
  const format = useFormat();
  const { problem } = job;
  if (problem !== null)
    return (
      <li className="space-y-3 rounded-md border border-subtle p-3">
        <p className="font-semibold">{exposed(job.name)}</p>
        <Notice tone="warn" sign="skip" title={words.jobs.states.unreadable}>
          <p lang="en">{exposed(problem)}</p>
        </Notice>
        {/* A pause needs nothing of what cannot be read. */}
        {job.enabled ? <PauseJob job={job} /> : <p>{words.jobs.states.paused}</p>}
      </li>
    );
  // The last run is shown above with its link; the history lists the others.
  const earlier = job.history.filter((run) => run.exec_id !== job.last?.exec_id);
  return (
    <li className="space-y-3 rounded-md border border-subtle p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-semibold">{exposed(job.name)}</p>
        <p className="text-sm text-secondary">
          {words.jobs.states[job.enabled ? (job.over === null ? "active" : "over") : "paused"]}
        </p>
      </div>
      {job.schedule !== null && job.timezone !== null && (
        <p>
          {exposed(job.schedule)} ({words.jobs.clock(job.timezone)})
        </p>
      )}
      {job.due_utc !== null && <p>{words.jobs.due(format.time(job.due_utc))}</p>}
      {job.enabled && job.over === null && (
        <div className="space-y-1">
          <p className="font-medium">{words.jobs.next}</p>
          {job.next.length === 0 ? (
            <p>{words.jobs.nextNone}</p>
          ) : (
            <ol className="list-decimal ps-5">
              {job.next.map((moment) => (
                <li key={moment.utc}>{moment.local}</li>
              ))}
            </ol>
          )}
        </div>
      )}
      {!job.enabled && (
        <p>
          {[job.paused, job.over ?? words.jobs.pausedBy].filter((one) => one !== null).join(" ")}
        </p>
      )}
      {job.enabled && job.over !== null && <p>{job.over}</p>}
      {job.asked_utc !== null && <p>{words.jobs.asked(format.time(job.asked_utc))}</p>}
      {job.consecutive_failures > 0 && <p>{words.jobs.failures(job.consecutive_failures)}</p>}
      <div className="space-y-1">
        <p className="font-medium">{words.jobs.last}</p>
        {job.last === null ? <p>{words.jobs.lastNone}</p> : <RunLine run={job.last} />}
      </div>
      {job.missed > 0 && (
        <div className="space-y-1">
          <p>{job.missed_more ? words.jobs.missedMore : words.jobs.missed(job.missed)}</p>
          <p className="text-secondary">{words.jobs.missedAbout}</p>
        </div>
      )}
      {earlier.length > 0 && (
        <div className="space-y-1">
          <p className="font-medium">{words.jobs.history}</p>
          <ul className="space-y-1">
            {earlier.map((run) => (
              <li key={run.exec_id}>
                <RunLine run={run} />
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="space-y-1">
        <p className="font-medium">{words.jobs.rights}</p>
        {job.rights.length === 0 ? (
          <p>{words.jobs.rightsNone}</p>
        ) : (
          <ul className="list-disc ps-5">
            {job.rights.map((right) => (
              <li key={right.permission}>{rightWord(right, words.jobs.rightNames)}</li>
            ))}
          </ul>
        )}
        {job.rights.length > 0 && job.rights_applied && (
          <p className="text-secondary">{words.jobs.rightsHeld}</p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {job.enabled && <StartNow job={job} />}
        {/* What is over has no moment to pause, and a resume would have none to go on to. */}
        {job.enabled && job.over === null && <PauseJob job={job} />}
        {!job.enabled && job.over === null && (
          <>
            <p className="text-secondary">{words.jobs.startPaused}</p>
            <ResumeJob job={job} />
          </>
        )}
      </div>
    </li>
  );
}

/** One run or one moment of a job: what became of it, when it was planned, and the link to the run where it has one. */
function RunLine({ run }: { run: SiteJobRun }) {
  const words = useSettingsWords();
  const status = words.jobs.statuses[run.status] ?? exposed(run.status);
  return (
    <div className="space-y-1">
      <p>
        {status} · {run.scheduled}
      </p>
      {run.summary !== null && <p className="text-secondary">{exposed(run.summary)}</p>}
      {run.run_path !== null && (
        <LinkButton to={run.run_path} isSmall>
          {words.jobs.openRun}
        </LinkButton>
      )}
    </div>
  );
}

/** The words of one right, with the folders or addresses that it names. A right that the page does not know is shown by its name. */
function rightWord(
  right: SiteJob["rights"][number],
  names: Readonly<Record<string, (scopes: string) => string>>,
): string {
  const named = names[right.permission] as ((scopes: string) => string) | undefined;
  return named === undefined ? exposed(right.permission) : named(right.scopes.join(", "));
}

/** Asks for one run now. The kernel keeps the request until the run begins, so a second press before that asks for the same run. */
function StartNow({ job }: { job: SiteJob }) {
  const words = useSettingsWords();
  const language = useLayout(({ language }) => language);
  const start = useChange<object, unknown>({
    method: "POST",
    path: `/cron/${encodeURIComponent(job.job_id)}/trigger`,
    touches: [viewOf(language)],
  });
  return (
    <ConsequenceButton
      change={start}
      body={{}}
      title={words.jobs.startTitle(exposed(job.name))}
      about={words.jobs.startAbout}
      yes={words.jobs.startYes}
    >
      {words.jobs.startNow}
    </ConsequenceButton>
  );
}

function PauseJob({ job }: { job: SiteJob }) {
  const words = useSettingsWords();
  const language = useLayout(({ language }) => language);
  const pause = useChange<object, unknown>({
    method: "POST",
    path: `/cron/${encodeURIComponent(job.job_id)}/pause`,
    touches: [viewOf(language)],
  });
  return (
    <ConsequenceButton
      change={pause}
      body={{}}
      title={words.jobs.pauseTitle(exposed(job.name))}
      about={words.jobs.pauseAbout}
      yes={words.jobs.pauseYes}
    >
      {words.jobs.pause}
    </ConsequenceButton>
  );
}

function ResumeJob({ job }: { job: SiteJob }) {
  const words = useSettingsWords();
  const language = useLayout(({ language }) => language);
  const resume = useChange<object, unknown>({
    method: "POST",
    path: `/cron/${encodeURIComponent(job.job_id)}/resume`,
    touches: [viewOf(language)],
  });
  return (
    <ConsequenceButton
      change={resume}
      body={{}}
      title={words.jobs.resumeTitle(exposed(job.name))}
      about={words.jobs.resumeAbout}
      yes={words.jobs.resumeYes}
    >
      {words.jobs.resume}
    </ConsequenceButton>
  );
}

interface Wish {
  readonly name: string;
  readonly when: string;
  readonly text: string;
  readonly timezone: string;
}

/** As the server asks: a name that the clock of this computer knows. */
function isZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    return timeZone !== "";
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return false;
  }
}

/** A new job: the wish is written, its next moments are looked at, and only the yes saves what was looked at. */
function NewJob() {
  const words = useSettingsWords();
  const shared = useWords();
  const language = useLayout(({ language }) => language);
  const [name, setName] = useState("");
  const [when, setWhen] = useState("");
  const [what, setWhat] = useState("");
  const [zone, setZone] = useState(browserZone);
  // What was looked at, with the wish it was made from: the yes saves that wish and no other.
  const [seen, setSeen] = useState<{ wish: Wish; proposal: SiteJobProposal } | null>(null);
  // A look saves nothing, so it carries no command id: the page asks the server as it is, and shows what it answers.
  const [isLooking, setLooking] = useState(false);
  const [refusal, setRefusal] = useState<unknown>(null);
  // The yes removes the look with its button, so the word that it was saved is kept here.
  const [isSaved, setSaved] = useState(false);
  const [isTried, setTried] = useState(false);
  const save = useChange<Wish & { shown: string }, unknown>({
    method: "POST",
    path: "/cron/new",
    touches: [viewOf(language)],
    onDone: () => {
      setSaved(true);
      setTried(false);
      setSeen(null);
      setName("");
      setWhen("");
      setWhat("");
    },
  });
  const wish: Wish = {
    name: name.trim(),
    when: when.trim(),
    text: what.trim(),
    timezone: zone.trim(),
  };
  // Another wish needs another look: the yes stands only under the moments of the wish that is on the page.
  const isSeen = seen !== null && JSON.stringify(seen.wish) === JSON.stringify(wish);
  const wrong = {
    name: wish.name === "" ? words.jobs.noName : null,
    when: wish.when === "" ? words.jobs.noWhen : null,
    what: wish.text === "" ? words.jobs.noWhat : null,
    zone: isZone(wish.timezone) ? null : words.jobs.zoneWrong,
  };
  return (
    <div className="space-y-3">
      <TextField
        label={words.jobs.name}
        hint={words.jobs.nameHint}
        value={name}
        onChange={setName}
        most={64}
        problem={isTried ? wrong.name : null}
      />
      <TextField
        label={words.jobs.when}
        hint={words.jobs.whenHint}
        value={when}
        onChange={setWhen}
        most={300}
        problem={isTried ? wrong.when : null}
      />
      <TextField
        label={words.jobs.what}
        hint={words.jobs.whatHint}
        value={what}
        onChange={setWhat}
        most={2000}
        problem={isTried ? wrong.what : null}
      />
      <TextField
        label={words.jobs.zone}
        hint={words.jobs.zoneHint}
        value={zone}
        onChange={setZone}
        isCode
        most={64}
        problem={isTried ? wrong.zone : null}
      />
      <Button
        look="main"
        isBusy={isLooking}
        onClick={() => {
          setSeen(null);
          setSaved(false);
          setRefusal(null);
          setTried(true);
          if (Object.values(wrong).some((problem) => problem !== null)) return;
          setLooking(true);
          change<SiteJobProposal>("POST", "/cron/proposals", wish)
            .then((proposal) => setSeen({ wish, proposal }))
            .catch((error: unknown) => setRefusal(error))
            .finally(() => setLooking(false));
        }}
      >
        {words.jobs.look}
      </Button>
      {isSaved && (
        <div role="status">
          <State sign="check" tone="good">
            {words.jobs.saved}
          </State>
        </div>
      )}
      {refusal !== null && !isSignedOut(refusal) && (
        <Wrong error={refusal} title={shared.sent.refused} />
      )}
      {isSeen && (
        <section
          aria-label={words.jobs.before}
          className="space-y-3 rounded-md border border-subtle p-3"
        >
          <h3 className="font-semibold">{words.jobs.before}</h3>
          <Facts>
            <Fact name={words.jobs.schedule}>{exposed(seen.proposal.schedule)}</Fact>
          </Facts>
          <div className="space-y-1">
            <p className="font-medium">{words.jobs.next}</p>
            {seen.proposal.next.length === 0 && <p>{words.jobs.nextNone}</p>}
            <ol className="list-decimal ps-5">
              {seen.proposal.next.map((moment) => (
                <li key={moment.utc}>{moment.local}</li>
              ))}
            </ol>
          </div>
          <p className="text-secondary">{words.jobs.rightsNone}</p>
          {seen.proposal.notes.map((note) => (
            <p key={note} className="text-secondary">
              {exposed(note)}
            </p>
          ))}
          <ConsequenceButton
            change={save}
            body={{ ...seen.wish, shown: seen.proposal.next.map((moment) => moment.utc).join(",") }}
            title={words.jobs.saveTitle}
            about={words.jobs.saveAbout}
            yes={words.jobs.saveYes}
          >
            {words.jobs.saveOpen}
          </ConsequenceButton>
        </section>
      )}
    </div>
  );
}
