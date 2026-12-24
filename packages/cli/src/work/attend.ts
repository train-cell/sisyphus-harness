/** Works on a run that has begun, and shows it: at the terminal of a person, for a program, or for nobody but the record. */
import { setTimeout as sleep } from "node:timers/promises";
import { type ProjectSetup, readOwn, readProject } from "@harness/importers";
import { Cancelled, type History, SessionTrees } from "@harness/runtime";
import { Person } from "../ask.ts";
import type { Invocation } from "../command.ts";
import { EXIT, type ExitCode, exitOfRun } from "../exit.ts";
import { hasPerson } from "../io.ts";
import { readModels } from "../models/settings.ts";
import { EventLines } from "../show/events.ts";
import { receiptText } from "../show/receipt.ts";
import type { Sitting } from "./approver.ts";
import { type WorkResult, work } from "./assemble.ts";
import type { Job } from "./begin.ts";
import { hookFolders } from "./hook-places.ts";
import { chooseModel, meet } from "./provider.ts";
import { tellOfRise } from "./rise.ts";
import { takeoverAfter } from "./takeover.ts";

const NOTHING: ProjectSetup = {
  instructions: [],
  skills: [],
  commands: [],
  servers: [],
  notes: [],
};

type Lines = Pick<EventLines, "show" | "endText">;

/** A surface that draws, such as the terminal interface. It shows the events itself and has its own way to ask. */
export interface Stage extends Lines {
  /** The run is there, and nothing of it has happened yet. */
  begins(job: Job): Promise<void>;
  /** The run has ended, and another model goes on with the task. */
  goesOver(notice: string): Promise<void>;
  readonly sitting: Sitting;
}

/** `run` and `resume` hand on what they were called with, so a stage reaches this place through them. */
type Surface = Pick<Invocation, "io" | "output" | "kernel" | "look"> & {
  readonly stage?: Stage;
  /** What a program gets beside the receipt. */
  readonly more?: object;
};

/** Works until the task has its end. When another model takes it over, that is said, and its run follows at once. */
export async function attend(surface: Surface, first: Job): Promise<ExitCode> {
  const { io, output, kernel, look, stage } = surface;
  const system = await kernel.system();
  for (let job = first; ; ) {
    const result = await oneRun(surface, job);
    await tellOfRise(system, job, output, look);
    const next = await takeoverAfter(system, job, result.receipt);
    if (next === null || "why" in next || io.interrupted.aborted) {
      if (next !== null && "why" in next)
        output.note(look.quiet(`· nobody takes over: ${next.why}`));
      return tell(surface, job.grant.run.run_id, result);
    }
    // The receipt of a run that is not the last one is no result of the command, and its record keeps it.
    if (stage !== undefined) await stage.goesOver(next.notice);
    else {
      if (output.form === "human") output.text(receiptText(result.receipt, look));
      output.note(look.warn(`→ ${next.notice}`));
    }
    await pause(next.waitMs, io.interrupted);
    job = next.job;
  }
}

/** Ends early when somebody stops the command. The next run begins then and is cancelled at once, so its record says why. */
const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  sleep(ms, undefined, { signal }).catch((error: unknown) => {
    if (!signal.aborted) throw error;
  });

async function oneRun(surface: Surface, job: Job): Promise<WorkResult> {
  const { io, output, kernel, look, stage } = surface;
  const { run } = job.grant;
  const { run_id, contract } = run;
  const { appHome } = kernel;
  const system = await kernel.system();
  const note = (text: string) => output.note(look.quiet(`· ${text}`));
  await stage?.begins(job);

  // The run is there already. Whoever stops now waits for a moment, and then the run is cancelled and has its record.
  const asked = new AbortController().signal;
  const model = await meet(chooseModel(await readModels(appHome), job.model), asked);
  for (const text of model.notes) note(text);
  const setup = await readProject(contract.project.root);
  const own = await readOwn(appHome);
  for (const { path, text } of [...setup.notes, ...own.notes]) note(`${path}: ${text}`);
  const history = await historyOf(system, contract.session_id, job.after);

  const stop = new AbortController();
  const cancel = () => stop.abort(new Cancelled("user_cancelled"));
  if (io.interrupted.aborted) cancel();
  io.interrupted.addEventListener("abort", cancel, { once: true });

  const lines = stage ?? new EventLines(output, look, false);
  const shown = new AbortController();
  const following = (async () => {
    for await (const event of system.follow(run_id, run.last_seq, { signal: shown.signal }))
      lines.show(event);
  })();
  // The record is what counts. Whoever cannot see it any more is told, and the work goes on.
  const watching = following.catch((error: unknown) => {
    if (!shown.signal.aborted) note(`the run cannot be shown any more: ${String(error)}`);
  });
  let result: WorkResult;
  try {
    result = await work({
      appHome,
      grant: job.grant,
      model,
      setup: job.hasServers ? setup : { ...setup, servers: [] },
      own: job.hasServers ? own : { ...own, servers: NOTHING.servers },
      hookFolders: hookFolders(appHome),
      asking: {
        owner: () => kernel.owner(),
        sitting: stage?.sitting ?? (hasPerson(io) ? sittingAt(surface, lines) : null),
        look,
        patienceMs: job.patienceMs,
      },
      note,
      signal: stop.signal,
      ...(history === null ? {} : { history }),
      ...(job.goalMessage === undefined ? {} : { goalMessage: job.goalMessage }),
      ...(job.preference === undefined ? {} : { preference: job.preference }),
      ...(job.route?.from === undefined ? {} : { from: job.route.from }),
    });
    await watching;
  } finally {
    shown.abort();
    io.interrupted.removeEventListener("abort", cancel);
  }
  lines.endText();
  return result;
}

/** One question after the other at this terminal. Between them the keyboard belongs to the terminal, so Ctrl-C stops the run. */
function sittingAt({ io, output }: Surface, lines: Lines): Sitting {
  return {
    async ask(text, signal) {
      const person = new Person(io);
      try {
        lines.endText();
        output.note(text);
        return await person.yesToThis("Allow this once?", signal);
      } finally {
        person.close();
      }
    },
  };
}

async function historyOf(
  system: Awaited<ReturnType<Surface["kernel"]["system"]>>,
  sessionId: string,
  after: string | null,
): Promise<History | null> {
  if (after === null) return null;
  const trees = new SessionTrees(system);
  return trees.goTo(await trees.read(sessionId), after);
}

async function tell(
  { output, kernel, look, io, more }: Surface,
  run_id: string,
  result: WorkResult,
): Promise<ExitCode> {
  const { receipt, unanswered, refused, answer } = result;
  const run = await (await kernel.system()).call("run.get", { run_id });
  if (output.form !== "jsonl") {
    // For a program the answer is in the same value. A person has read it while it came.
    output.result({ ...receipt, answer, ...more }, () => receiptText(receipt, look));
  }
  if (refused !== null) output.note(look.warn(`a hook refused this: ${refused}`));
  if (io.interrupted.aborted) return EXIT.interrupted;
  const exit = exitOfRun(run);
  if (unanswered > 0 && exit !== EXIT.reconcile) {
    output.note(
      look.warn(
        `? ${unanswered === 1 ? "one question" : `${unanswered} questions`} of this run had no answer, so it did less than it wanted`,
      ),
    );
    if (exit !== EXIT.success) return EXIT.personNeeded;
  }
  return exit;
}
