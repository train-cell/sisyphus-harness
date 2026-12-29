/**
 * `/away on|off` (plan §13, function 6): the owner switches away mode from the chat. The kernel holds the mode, keeps the computer awake and ends
 * it at its time or with the battery; `away` in the terminal and the page use the same method. It gives no right to anything, so the chat gets no
 * right by it either. The channel lets only the owner's own chat come here.
 *
 * What the chat hears is what the kernel says after the command, never what the command wanted. The command has the name of its message: one
 * that is handled again, because its answer was lost, begins and ends nothing a second time.
 */
import type { KernelClient, MethodResults } from "@harness/protocol";
import { KernelError } from "@harness/protocol";
import { localTimeOf } from "./morning.ts";
import { type Language, say, type WordKey } from "./words.ts";

type Away = MethodResults["kernel.away_mode_status"];

/** What `away on` takes in the terminal when no time is named, and the page too: a night. The chat names no time. */
const USUAL_MS = 10 * 3_600_000;
/** The clocks of the phone and of the computer may differ a little: a choice at the computer counts as later only beyond this. */
const CLOCK_SLACK_MS = 60_000;
/** The lock of the lasting program (packages/cli/src/daemon/lock.ts). Without that program no job of the calendar begins, whatever the mode allows. */
const LASTING_PROGRAM = { kind: "resource", name: "daemon" } as const;

export interface AwayMessage {
  /** The name of the message, the same each time that it is handled. */
  readonly key: string;
  /** When the owner has sent it: the ten hours count from there, also when the computer slept until now. */
  readonly said_ms: number;
  readonly now_ms: number;
  readonly zone: string;
}

export async function awayText(
  kernel: KernelClient,
  language: Language,
  on: boolean,
  message: AwayMessage,
): Promise<string> {
  const command_id = `away-${message.key}`;
  const status = () => kernel.call("kernel.away_mode_status", {});
  const saidOn = async (now: Away): Promise<string> => {
    const { holder } = await kernel.call("guards.lock_holder", LASTING_PROGRAM);
    return wordsOf(now, holder !== null, language, message.zone);
  };
  if (!on) {
    // A message that waited while the computer slept may be older than the mode that is on now: a mode that began at the computer after
    // the owner sent it is a later choice, and the message does not end it.
    const mode = await status();
    if (mode.is_on && isAfter(mode.since_utc, message)) return saidOn(mode);
    await kernel.call("kernel.away_mode_set", { command_id, until_utc: null });
    const now = await status();
    return now.is_on ? saidOn(now) : say("away_off", language);
  }
  // It is on already: what the person chose at the computer, a longer time or other work, stays as it is.
  const before = await status();
  if (before.is_on) return saidOn(before);
  // The mode has ended since the owner sent this, by a person at the computer, by its time or by the battery. A message that had come at once
  // would be over with it, so a late one does not bring it back.
  if (isAfter(before.ended_utc, message)) return say("away_ended", language);
  const until = Math.min(message.said_ms, message.now_ms) + USUAL_MS;
  if (until <= message.now_ms) return say("away_too_old", language);
  try {
    await kernel.call("kernel.away_mode_set", {
      command_id,
      until_utc: new Date(until).toISOString(),
      may_run: ["cron"],
    });
  } catch (error) {
    if (!(error instanceof KernelError && error.code === "ERR_AWAY_REFUSED")) throw error;
    const { machine } = await kernel.call("kernel.resource_status", {});
    return machine.battery_percent === null
      ? say("away_no_reading", language)
      : say("away_low", language, { percent: String(machine.battery_percent) });
  }
  const now = await status();
  return now.is_on ? saidOn(now) : say("away_ended", language);
}

/** Whether this moment of the kernel is later than the message, as far as two clocks can tell. */
function isAfter(utc: string | null | undefined, { said_ms }: AwayMessage): boolean {
  return utc !== null && utc !== undefined && Date.parse(utc) > said_ms + CLOCK_SLACK_MS;
}

/** The mode that is on, in one paragraph for each language: until when, whether the computer stays awake, and what may begin meanwhile. */
function wordsOf(now: Away, hasProgram: boolean, language: Language, zone: string): string {
  if (language === "both")
    return `${wordsOf(now, hasProgram, "el", zone)}\n${wordsOf(now, hasProgram, "en", zone)}`;
  const parts: WordKey[] = [now.keeps_awake ? "away_awake" : "away_not_awake"];
  if (now.may_run.includes("cron")) parts.push(hasProgram ? "away_may_cron" : "away_no_program");
  if (now.may_run.includes("trials")) parts.push("away_may_trials");
  if (now.may_run.length === 0) parts.push("away_may_nothing");
  const until = localTimeOf(Date.parse(now.until_utc ?? ""), zone);
  return [
    say("away_on", language, { until }),
    ...parts.map((key) => say(key, language)),
    say("away_no_right", language),
  ].join(" ");
}
