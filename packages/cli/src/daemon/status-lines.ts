/** The lines of `daemon status` for a person, in English or in Greek. The page of the Studio has the same facts in its own words. */
import type { SiteDaemon, SiteNight } from "@harness/bff";
import { oneLine } from "@harness/tools/text";
import type { Language } from "../history/language.ts";
import { localTime } from "../show/look.ts";
import { nightLines } from "./night-lines.ts";
import type { DaemonWords } from "./words.ts";

const NAME = 80;
const SUMMARY = 160;
/** So many questions have a line of their own. */
const LINES = 5;

const timeOf = (utc: string | null): string | null => (utc === null ? null : localTime(utc));

export function statusLines(view: SiteDaemon, words: DaemonWords, language: Language): string[] {
  return [
    view.running ? words.runningLine(view.pid, timeOf(view.since)) : words.stoppedLine,
    words.lastLook(timeOf(view.last_look_at)),
    ...jobLines(view.scheduler, words),
    ...view.channels.flatMap((channel) => [
      words.channel(
        channel.on,
        channel.running,
        timeOf(channel.last_end),
        channel.running ? words.whenItEnds : (timeOf(channel.next) ?? words.nothing),
      ),
      ...(channel.paired === false ? [words.noPhone] : []),
    ]),
    nightLine(view.nightly, words),
    ...triedLines(view.nightly.nights[0], words, language),
    ...waitingLines(view.waiting, words),
    ...(view.woken === null
      ? []
      : [words.lastSleep, ...view.woken.text.split("\n").map((line) => `  ${line}`)]),
    ...(view.last_error === null
      ? []
      : [
          words.lastError(
            localTime(view.last_error.at),
            `${view.last_error.code}: ${oneLine(view.last_error.words, SUMMARY)}`,
          ),
        ]),
  ];
}

function jobLines(jobs: SiteDaemon["scheduler"], words: DaemonWords): string[] {
  const broken = jobs.unreadable === 0 ? [] : [words.unreadable(jobs.unreadable)];
  if (jobs.jobs === 0) return [words.noJobs, ...broken];
  const nameOf = ({ name }: { readonly name: string }) => oneLine(name, NAME);
  const { last, next } = jobs;
  return [
    words.jobs(jobs.on, jobs.jobs),
    ...jobs.at_work.map((job) => words.atWork(nameOf(job), job.at.local)),
    last === null ? words.noLastJob : words.lastJob(nameOf(last), last.status_text, last.at.local),
    next === null ? words.noNextJob : words.nextJob(nameOf(next), next.at.local),
    ...(next === null || next.waits_for.length === 0 ? [] : [words.nextWaits(next.waits_for)]),
    ...jobs.said.map(({ text, at }) => words.said(oneLine(text, SUMMARY), at.local)),
    ...broken,
  ];
}

/** The next night is the time it begins; while the night of this day is still to end, it is the next look. */
function nightLine(night: SiteDaemon["nightly"], words: DaemonWords): string {
  const next = night.on ? (timeOf(night.next) ?? words.tonight) : null;
  return words.nightly(night.on, timeOf(night.last_end), next, night.failed, night.unfinished);
}

/** What the harness has tried for itself in the last night. */
function triedLines(
  night: SiteNight | undefined,
  words: DaemonWords,
  language: Language,
): string[] {
  if (night === undefined) return [];
  return [words.tried(night.night), ...nightLines(night, language).map((line) => `  ${line}`)];
}

function waitingLines(waiting: SiteDaemon["waiting"], words: DaemonWords): string[] {
  if (waiting.count === 0) return [words.noneWait];
  const { questions, changes, deliveries, jobs } = waiting;
  const asked = waiting.count - changes.length - deliveries - jobs.length;
  const shown = questions.slice(0, LINES);
  return [
    words.waiting(waiting.count),
    ...shown.map(({ code, summary, expires_at_utc }) =>
      words.question(code, oneLine(summary, SUMMARY), localTime(expires_at_utc)),
    ),
    ...(asked > shown.length ? [words.moreQuestions(asked - shown.length)] : []),
    ...(changes.length === 0 ? [] : [words.changes(changes.length)]),
    ...(deliveries === 0 ? [] : [words.deliveries(deliveries)]),
    ...jobs.slice(0, LINES).map(({ job_id, name }) => words.stuckJob(oneLine(name, NAME), job_id)),
    ...(jobs.length > LINES ? [words.moreStuck(jobs.length - LINES)] : []),
  ];
}
