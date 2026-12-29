/**
 * The last step of a night: the harness improves itself (plan §10.1). The engine is asked first whether there is anything to do. Only then the
 * models of the person are looked at, so a night without a weakness sends nothing to anybody. What was missing, what was tried and what it
 * cost stands in the record that the engine writes.
 */
import type { SiteNight } from "@harness/bff";
import type { Call } from "@harness/cron";
import type { KernelClient } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import { languageOf } from "../history/language.ts";
import { CURATED_SENTENCES, readCurated } from "./curated.ts";
import type { Start } from "./night.ts";
import { writeHands } from "./night-hands.ts";
import { readNight } from "./night-record.ts";
import { tellPerson } from "./waking-ports.ts";

const SENTENCE = 400;

export function improving({
  appHome,
  kernel,
  start,
  night,
  mustWait = () => Promise.resolve(false),
}: {
  readonly appHome: string;
  readonly kernel: KernelClient;
  readonly start: Start;
  readonly night: string;
  /** Asked once there is something to try. True: the step does not begin now, and whoever asked knows why. A person who begins it does not wait. */
  readonly mustWait?: () => Promise<boolean>;
}): Start {
  return async (words, signal) => {
    const mine = [...words, "--night", night];
    const seen = await start([...mine, "--look"], signal);
    if (seen.code !== 0 || !isReady(seen.out) || (await mustWait())) return seen;
    const hands = await writeHands({ appHome, system: kernel, signal });
    return start([...mine, "--hands", hands], signal);
  };
}

const isReady = (out: string): boolean => (JSON.parse(out) as { code?: unknown }).code === "ready";

/** The hours between which a phone may ring for it. */
const [MORNING, EVENING] = [8, 22];
/** What the person hears about: a change that was tried. That something is missing stands in the status, and rings no phone each morning. */
const TOLD: ReadonlySet<string> = new Set([
  ...["accepted", "by_itself", "rejected", "undecided", "waits", "goes_on"],
]);
/** Also when the last look of the night found something missing: a model that has worked for hours is no secret. */
const hasTried = ({ steps }: SiteNight): boolean =>
  steps.some(({ what, attempts }) => what === "prove" && (attempts ?? 0) > 0);

/** In the morning one message says what the night has done, over the channel that is on. A night without anything new sends none. */
export async function tellMorning(
  call: Call,
  appHome: string,
  night: string,
  now: Date,
  isImproving: boolean,
): Promise<void> {
  const curated = readCurated(appHome, night)?.said[languageOf(process.env)];
  const lines = [
    ...(isImproving ? triedLine(appHome, night) : []),
    ...(curated === undefined ? [] : [oneLine(curated, CURATED_SENTENCES)]),
  ];
  if (lines.length === 0) return;
  const text = lines.join("\n");
  await tellPerson(call, { kind: "night_summary", about: night, text, at: morningAfter(now) });
}

/** What the night has tried, what it cost and what waits. */
function triedLine(appHome: string, night: string): string[] {
  const told = readNight(appHome, night);
  if (told === null || told.code === null || !(TOLD.has(told.code) || hasTried(told))) return [];
  if (told.steps.length === 0) return [];
  return [oneLine(told.said[languageOf(process.env)], SENTENCE)];
}

/** Now by day, and else the next eight o'clock. A night can begin at eleven in the evening and be over before midnight. */
export function morningAfter(now: Date): Date {
  const hour = now.getHours();
  if (hour >= MORNING && hour < EVENING) return now;
  const morning = new Date(now.getTime());
  if (hour >= EVENING) morning.setDate(morning.getDate() + 1);
  morning.setHours(MORNING, 0, 0, 0);
  return morning;
}

/** One line for the log: what the night has done or what was missing. */
export function sayImproved(appHome: string, night: string, say: (line: string) => void): void {
  const said = readNight(appHome, night)?.said;
  if (said !== undefined) say(`the night: ${oneLine(said[languageOf(process.env)], SENTENCE)}`);
}

/** The same for what the curator has done. It says nothing when nothing is new. */
export function sayCurated(appHome: string, night: string, say: (line: string) => void): void {
  const said = readCurated(appHome, night)?.said[languageOf(process.env)];
  if (said !== undefined) say(`the night: ${oneLine(said, CURATED_SENTENCES)}`);
}
