/**
 * `daemon`: the lasting program of this home (plan §6.1 line 253). `daemon start` leaves one program running in the background, `daemon
 * status` says whether it runs and when it last looked, and `daemon stop` asks it to end. Whether it runs is the kernel's lease, never a
 * file: see packages/cli/src/daemon/lock.ts. Nothing starts at login: the person starts it, and nothing does it for them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isOn } from "@harness/gateways";
import { KernelClient } from "@harness/protocol";
import { numberOf, textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { freeLock, HOME_LOCK, isHeld, STOP_LOCK, takeLock } from "../daemon/lock.ts";
import { nightStatus } from "../daemon/night.ts";
import { serve } from "../daemon/serve.ts";
import { spawnServe, startOutcome } from "../daemon/spawn.ts";
import { readState } from "../daemon/state.ts";
import { type DaemonWords, daemonWordsOf } from "../daemon/words.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import { WHATSAPP } from "../work/flags.ts";

const WAIT_MS = 20_000;
const LOOK_AGAIN_MS = 50;

/** Waits until the condition holds, or until the time is up. True when it held. */
async function waitFor(condition: () => Promise<boolean>): Promise<boolean> {
  for (const deadline = Date.now() + WAIT_MS; !(await condition()); ) {
    if (Date.now() > deadline) return false;
    await new Promise((done) => setTimeout(done, LOOK_AGAIN_MS));
  }
  return true;
}

export const daemon: Command = {
  name: "daemon",
  places: [],
  options: {},
  summary: "the lasting program of this home: start it, see whether it runs, stop it",
  help: `Runs in the background until you stop it, for this home only. It is off until you start it.
  daemon start     one program for the home. A second start says that one runs already
  daemon status    whether it runs, the pid, the last look and what runs (in English or in Greek)
  daemon stop      asks it to end, and waits until it has
A kill of the program, or of the kernel, ends it. Nothing starts it at login: that is up to you.`,
  async run(invocation: Invocation): Promise<ExitCode> {
    return statusOf(invocation);
  },
};

export const daemonStatus: Command = {
  name: "daemon status",
  places: [],
  options: {},
  summary: "whether the lasting program runs, when it last looked, and what runs",
  help: "Asks the kernel whether the program holds the home, and reads what it wrote last. The same as JSON with --json.",
  async run(invocation: Invocation): Promise<ExitCode> {
    return statusOf(invocation);
  },
};

export const daemonStart: Command = {
  name: "daemon start",
  places: [],
  options: {},
  summary: "start the lasting program for this home, in the background",
  help: "Starts one program for this home and returns when it holds its lease. A second start says that one runs already.",
  async run({ io, output, kernel }: Invocation): Promise<ExitCode> {
    const words = daemonWordsOf(languageOf(io.env));
    const system = await kernel.system();
    if (await isHeld(system, HOME_LOCK)) {
      output.result({ state: "already_running", running: true }, () => words.alreadyRuns);
      return EXIT.failedCheck;
    }
    const child = spawnServe(kernel.appHome, io.env, ["--project", io.cwd]);
    // Started means that this child holds the lease. Another program may hold it instead: then this child ends at once, and that is a refusal.
    await waitFor(async () => {
      if (child.exitCode !== null) return true;
      return readState(kernel.appHome)?.pid === child.pid && (await isHeld(system, HOME_LOCK));
    });
    if (startOutcome(child.exitCode) === "refused") {
      output.result({ state: "already_running", running: true }, () => words.alreadyRuns);
      return EXIT.failedCheck;
    }
    if (child.exitCode !== null || readState(kernel.appHome)?.pid !== child.pid) {
      const tail = logTail(kernel.appHome);
      output.result({ state: "failed", running: false }, () => words.startFailed(tail));
      return EXIT.unavailable;
    }
    const pid = child.pid ?? 0;
    output.result({ state: "started", running: true, pid }, () => words.started(pid));
    return EXIT.success;
  },
};

export const daemonStop: Command = {
  name: "daemon stop",
  places: [],
  options: {},
  summary: "ask the lasting program to end, and wait until it has",
  help: "The stop is a kernel lock that the program looks at. The program ends after its next look, and it releases its lease.",
  async run({ io, output, kernel }: Invocation): Promise<ExitCode> {
    const words = daemonWordsOf(languageOf(io.env));
    const system = await kernel.system();
    if (!(await isHeld(system, HOME_LOCK))) {
      output.result({ stopped: false, running: false }, () => words.notRunning);
      return EXIT.success;
    }
    // Held by this stop until the program has gone: the program looks at this lock, and it finds it taken.
    await waitFor(() => takeLock(system, STOP_LOCK, "daemon-stop"));
    // The stop holds its lock on `system`, and the kernel takes locks only in order: the looks go on a connection of their own.
    const looks = await KernelClient.connect({ appHome: kernel.appHome, as: "system" });
    try {
      const ended = await waitFor(async () => !(await isHeld(looks, HOME_LOCK)));
      if (!ended) {
        output.result({ stopped: false, running: true }, () => words.stopTimedOut);
        return EXIT.unavailable;
      }
    } finally {
      // intentionally ignored: the kernel frees a lock with its connection, which ends with the command, so a failed release loses nothing.
      await freeLock(system, STOP_LOCK, "daemon-stop").catch(() => undefined);
      looks.close();
    }
    output.result({ stopped: true, running: false }, () => words.stopped);
    return EXIT.success;
  },
};

/** The program that the start runs. Its options are for tests: a short look, and a short limit for a late look. */
export const daemonServe: Command = {
  name: "daemon serve",
  places: [],
  options: {
    "look-ms": { type: "string" },
    "late-ms": { type: "string" },
    "channel-first-ms": { type: "string" },
    "channel-most-ms": { type: "string" },
    "channel-steady": { type: "boolean" },
    project: { type: "string", short: "C" },
  },
  summary:
    "the lasting program itself, in the foreground; `daemon start` runs it in the background",
  help: "Holds the home's lease until a stop asks it to end. Start it with: daemon start.",
  async run({ given, kernel, io }: Invocation): Promise<ExitCode> {
    const connection = await kernel.system();
    const end = await serve(connection, kernel.appHome, {
      ...optional("lookMs", numberOf(given, "look-ms")),
      ...optional("lateMs", numberOf(given, "late-ms")),
      ...optional("channelFirstMs", numberOf(given, "channel-first-ms")),
      ...optional("channelMostMs", numberOf(given, "channel-most-ms")),
      channelSteady: given.options["channel-steady"] === true,
      project: textOf(given, "project") ?? io.cwd,
      signal: io.interrupted,
    });
    if (end === "already_running") return EXIT.denied;
    return end === "interrupted" ? EXIT.interrupted : EXIT.success;
  },
};

const optional = (
  key: "lookMs" | "lateMs" | "channelFirstMs" | "channelMostMs",
  value: number | undefined,
) => (value === undefined ? {} : { [key]: value });

const logTail = (appHome: string): string => {
  try {
    const lines = readFileSync(join(appHome, "daemon", "log.txt"), "utf8")
      .trim()
      .split("\n");
    return lines.slice(-3).join(" | ");
  } catch {
    return "(no log)";
  }
};

async function statusOf({ io, output, kernel }: Invocation): Promise<ExitCode> {
  const words: DaemonWords = daemonWordsOf(languageOf(io.env));
  const system = await kernel.system();
  const running = await isHeld(system, HOME_LOCK);
  const state = readState(kernel.appHome);
  const channel = state?.channels?.whatsapp ?? null;
  const whatsappOn = await isOn(system, WHATSAPP);
  const night = await nightStatus(system);
  const channelNext =
    whatsappOn && channel?.running === true
      ? words.whenItEnds
      : (channel?.next_at ?? words.nothing);
  // The next night is the time it begins; while the night of this day is still to end, it is the next look.
  const nightNext = night.on ? (night.next ?? words.tonight) : null;
  const value = {
    running,
    pid: running ? (state?.pid ?? null) : null,
    last_look_at: state?.last_look_at ?? null,
    last_away: state?.last_away ?? null,
    last_error: state?.last_error ?? null,
    scheduler: { on: false, last_end: null, next: null },
    channels: [
      {
        name: "whatsapp",
        on: whatsappOn,
        running: channel?.running === true,
        pid: channel?.running === true ? (channel.pid ?? null) : null,
        last_end: channel?.last_end ?? null,
        next: channel?.running === true ? null : (channel?.next_at ?? null),
      },
    ],
    nightly: {
      on: night.on,
      last_end: night.last_end,
      next: night.on ? night.next : null,
      failed: night.failed,
      hour: night.hour,
    },
  };
  output.result(value, () =>
    [
      running ? words.runningLine(value.pid) : words.stoppedLine,
      words.lastLook(value.last_look_at),
      words.jobs,
      words.channel(whatsappOn, channel?.running === true, channel?.last_end ?? null, channelNext),
      words.nightly(night.on, night.last_end, nightNext, night.failed),
    ].join("\n"),
  );
  return EXIT.success;
}
