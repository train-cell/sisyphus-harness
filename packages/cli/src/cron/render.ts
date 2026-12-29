/**
 * What `cron` puts on a terminal (plan H9, §13): the jobs, the offers, the runs and the job that a short ID picks. A name or a text that
 * somebody else wrote is a text for the screen: it goes through the door of packages/tools/src/text.ts (`oneLine`, which takes out every
 * sign that hides, turns or stretches a line), so that it cannot change what the person sees. A run is written in the words and in the
 * local time of the person, not in those of the job.
 */
import type { HistoryLine, JobLine, Language, Proposal, Zone } from "@harness/cron";
import { localText, momentsText, statusText } from "@harness/cron";
import { oneLine } from "@harness/tools/text";
import { UsageError } from "../errors.ts";
import type { CronWords } from "./words.ts";

/** How long a name may be on one line. A longer one is shortened with an ellipsis. */
export const NAME_LETTERS = 80;
/** How long a text of a job or of a run may be on one line. */
export const TEXT_LETTERS = 200;

export interface HistoryRow {
  readonly at: string;
  readonly status: string;
  readonly text: string | null;
}

export const isOffer = (line: JobLine): boolean => line.job_id.startsWith("offer:");

/** So long after its moment a job that is still waiting for it has missed it: nothing was running that could begin it. */
const MISSED_MS = 60_000;

const isMissed = ({ next, job }: JobLine): boolean =>
  next !== null &&
  job?.next_run_utc != null &&
  Date.now() - Date.parse(job.next_run_utc) > MISSED_MS;

export function jobLineText(line: JobLine, words: CronWords): string {
  return [
    `${line.job_id}  ${line.state}  ${oneLine(line.name, NAME_LETTERS)}`,
    ...(line.schedule === null ? [] : [`   ${oneLine(line.schedule, TEXT_LETTERS)}`]),
    ...(line.next === null ? [] : [`   ${words.next}: ${oneLine(line.next, TEXT_LETTERS)}`]),
    ...(isMissed(line) ? [`   ${words.missed}`] : []),
    ...line.notes.map((note) => `   ${oneLine(note, TEXT_LETTERS)}`),
    ...onwardLines(line, words).map((way) => `   ${way}`),
    ...(line.problem === null ? [] : [`   ${oneLine(line.problem, TEXT_LETTERS)}`]),
  ].join("\n");
}

/** What a person types so that a paused job goes on. One that is over cannot be resumed. */
function onwardLines({ job_id, job, is_over }: JobLine, words: CronWords): string[] {
  if (job?.paused === undefined || is_over) return [];
  return [job.paused.by === "failures" ? words.goesOnRepaired(job_id) : words.goesOn(job_id)];
}

/** Why one run of this job cannot be asked for, when that is because it is paused. */
export const pausedText = (line: JobLine, words: CronWords): string | null =>
  line.job?.paused === undefined
    ? null
    : [words.isPaused(oneLine(line.name, NAME_LETTERS)), ...onwardLines(line, words)].join(" ");

/** The jobs first, then the offers under their own heading, which says that nothing runs from them. */
export function listText(lines: readonly JobLine[], words: CronWords): string {
  if (lines.length === 0) return words.none;
  const jobs = lines.filter((line) => !isOffer(line));
  const offers = lines.filter(isOffer);
  return [
    ...(jobs.length === 0 ? [words.none] : jobs.map((line) => jobLineText(line, words))),
    ...(offers.length === 0
      ? []
      : [words.offers, ...offers.map((line) => jobLineText(line, words))]),
  ].join("\n");
}

/** The runs of a job in the words of the person and in the local time of the zone that the person has (not the job's). */
export function historyRows(
  rows: readonly HistoryLine[],
  language: Language,
  zone: Zone,
): HistoryRow[] {
  return rows.map(({ execution, text }) => ({
    at: localText(Date.parse(execution.scheduled_utc), zone),
    status: statusText(execution.status, language),
    text: text === null ? null : oneLine(text, TEXT_LETTERS),
  }));
}

export function historyText(rows: readonly HistoryRow[], words: CronWords): string {
  return rows.length === 0
    ? words.noRuns
    : rows
        .map(({ at, status, text }) =>
          text === null ? `${at}  ${status}` : `${at}  ${status}  ${text}`,
        )
        .join("\n");
}

/**
 * The job that a short ID means. The whole ID is always the job it names. Otherwise the ID that starts with the text is the job, when
 * only one job does. When more than one does, the person is told which ones. Anything else goes on unchanged, so that the kernel names
 * the reason (an offer, or a job that is not there).
 */
export function pickJob(lines: readonly JobLine[], text: string, words: CronWords): string {
  const jobs = lines.filter((line) => !isOffer(line)).map((line) => line.job_id);
  if (jobs.includes(text)) return text;
  const found = jobs.filter((id) => id.startsWith(text));
  if (found.length > 1) throw new UsageError(words.ambiguous(text, found));
  return found[0] ?? text;
}

export function proposalText(proposal: Proposal, words: CronWords, language: Language): string {
  const { job } = proposal;
  const says = job.does.kind === "remind" ? oneLine(job.does.text, TEXT_LETTERS) : "";
  return [
    `${words.schedule}: ${proposal.schedule}`,
    `${words.zone}: ${job.timezone}`,
    `${words.next}: ${momentsText(job.trigger, proposal.next, language)}`,
    `${words.says}: ${says}`,
    `${words.rights}: ${job.permissions.length === 0 ? words.noRights : job.permissions.map(({ permission }) => permission).join(", ")}`,
    `${words.channel}: ${job.delivery_channel ?? words.noChannel}`,
    ...proposal.notes,
  ].join("\n");
}
