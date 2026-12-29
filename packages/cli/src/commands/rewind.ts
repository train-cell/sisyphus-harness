/**
 * `rewind TARGET [--turn N]`: brings back the files that the harness changed, from turn N of a run (or of the session's last run that
 * changed anything) on, as they were before the first of those changes (plan H12, §7.6). A change that a person made after the harness
 * stays, and it is named. What nobody knows is not touched. A rewind is a run of its own: `rewind RUN` undoes it.
 */
import type { KernelClient, RunSummary } from "@harness/protocol";
import {
  applyRewind,
  BEGIN,
  type Done,
  dropParts,
  END,
  JOIN_TURN,
  KernelRunStore,
  keptBytes,
  NO_USE,
  type Plan,
  planRewind,
  type RunRecord,
  receiptOf,
  rewindContract,
  type Target,
  type TaskContract,
} from "@harness/runtime";
import { numberOf } from "../arguments.ts";
import { askYes } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { PersonNeeded, Refused, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { hasPerson } from "../io.ts";
import { findRun, firstOf, hasEnded, isNoTask, isRewind, rewindGoal, shortId } from "../runs.ts";
import { count, type Look, wrapped } from "../show/look.ts";
import { everySign } from "../show/signs.ts";
import { newRunId } from "../work/begin.ts";
import { mustBeThere } from "../work/project.ts";

const UNCHANGED = "nothing was changed";
/** How the answer begins when no file is brought back. */
export const NOTHING = "nothing to bring back";

export type Owner = Awaited<ReturnType<Invocation["kernel"]["owner"]>>;

/** Where a rewind starts: the folder of its project, the session, the run, and the project as the kernel has it. */
export interface Where {
  readonly root: string;
  readonly session: string;
  readonly run: string;
  readonly project: TaskContract["project"];
  /** A run that is a part of a task: its rewind covers its own folder only. What it joined into the task stays. */
  readonly part: boolean;
}

/** Said of a part of a task, where a rewind of the part is not a rewind of the task. */
const PART_NOTE =
  "this run is a part of a task: only its own folder is brought back. What it joined into the task stays; rewind the task's lead to take that back";

export const rewind: Command = {
  name: "rewind",
  places: ["TARGET"],
  options: { turn: { type: "string" }, yes: { type: "boolean", short: "y" } },
  summary: "bring back the files that the harness changed, from a turn of a run",
  help: `TARGET is a session, or a run: its ID, the beginning of one, or "last". A rewind is a run too: rewind RUN undoes the rewind with that ID.
  --turn N        undo from turn N on (the whole run without it)
  -y, --yes       do not ask again. Needed where there is no terminal
The files are named before you are asked. Without a terminal and without --yes that is all it does.
A change of somebody else after the harness stays, and is named. A file that nobody can know about is not touched. What git ignores was
never kept, and neither was a file of more than 16 MiB.`,
  run: start,
};

async function start(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const typed = given.places[0] ?? "";
  const turn = numberOf(given, "turn");
  if (turn !== undefined && (!Number.isInteger(turn) || turn < 1)) {
    throw new UsageError("--turn is a number from 1");
  }
  const owner = await kernel.owner();
  const system = await kernel.system();
  const where = await whereOf(owner, system, typed);
  await mustBeThere(where.root);
  const [busy] = await busyOthers(owner, system, where, null);
  if (busy !== undefined) throw inUse(busy.run_id);
  const target: Target = {
    session: where.session,
    run: where.run,
    ...(turn === undefined ? {} : { turn }),
  };
  const records = await recordsFrom(owner, system, where, where.run);
  if (turn !== undefined && records[0]?.events.some(isJoin) === true)
    throw new UsageError(
      `${shortId({ run_id: where.run })} was done in parts and has no turns. Without --turn all of it is brought back`,
    );
  await dropParts(where.root, records);
  const plan = await planRewind(where.root, records, target);
  if (plan.actions.length === 0) {
    const said = summaryOf(plan);
    output.result(emptyOf(plan), () =>
      [look.quiet(said === NOTHING ? said : `${NOTHING}: ${said}`), ...stayLines(plan, look)].join(
        "\n",
      ),
    );
    return EXIT.success;
  }
  if (given.options.yes !== true) {
    const canAsk = hasPerson(io);
    output.note(wrapped(`${where.run}: ${summaryOf(plan)}`, look.width));
    // A person at a terminal reads the beginning of a long list. Whoever writes it into a file gets all of it.
    output.note(effectLines(plan, look, canAsk ? MOST_NAMES : Number.POSITIVE_INFINITY).join("\n"));
    if (where.part) output.note(wrapped(PART_NOTE, look.width));
    if (!canAsk)
      throw new PersonNeeded("nobody can be asked here. Look at the lines above and add --yes");
    if (!(await askYes(io, "Bring these files back?", UNCHANGED)))
      throw new PersonNeeded(UNCHANGED);
  }
  const done = await applying(where, owner, system, kernel.appHome, plan);
  output.result(done, () => doneText(done, look, where.part));
  return done.failed.length > 0 ? EXIT.failedCheck : EXIT.success;
}

/** The run of the rewind: a run of its own in the session, whose record holds the changes of the rewind. */
export async function applying(
  where: Where,
  owner: Owner,
  system: KernelClient,
  appHome: string,
  plan: Plan,
): Promise<Done> {
  const runId = newRunId();
  const { privacy } = (await system.call("run.get", { run_id: where.run })).contract;
  const contract = rewindContract({
    run_id: runId,
    session_id: where.session,
    project: where.project,
    goal: rewindGoal({ run_id: where.run }),
    privacy,
  });
  const grant = await system.call("run.submit", { contract, command_id: runId });
  // Two rewinds that start together both see each other here, and both refuse: a run that sees another open run gives way.
  const [busy] = await busyOthers(owner, system, where, runId);
  if (busy !== undefined) {
    await system.call("run.cancel", {
      command_id: `${runId}.cancel`,
      run_id: runId,
      reason: "another run of the project is open, so this rewind gives way",
    });
    throw inUse(busy.run_id);
  }
  const store = await KernelRunStore.connect({ appHome, grant });
  try {
    await store.open();
    // The first move of a run takes it from accepted to running, as the loop does. The file log ignores this event.
    await store.append({
      type: "status",
      payload: { phase: "rewind", of: where.run },
      nextState: "running",
    });
    const projectId = where.project.project_id ?? "";
    const done = await applyRewind(
      where.root,
      plan,
      { record: store, read: (handles) => keptBytes(system, projectId, handles) },
      runId,
    );
    const receipt = receiptOf(contract, {
      stop: null,
      results: [
        { check_id: "person", outcome: "passed", detail: "the person asked for this rewind" },
      ],
      answer: [],
      ...(await store.account()),
      canRewind: await store.canRewind(),
      usage: NO_USE,
      startedUtc: grant.run.created_at,
      nowMs: Date.now(),
    });
    // The ledger's way to the end is running, verifying, succeeded.
    await store.append({ type: "status", payload: { phase: "verify" }, nextState: "verifying" });
    await store.finish(receipt);
    return done;
  } finally {
    await store.close();
  }
}

/**
 * The open runs of the project (of the session, when the project has no id) except `own`: a rewind may not write beside one. A try of a
 * lesson has the ID of the project too, but it works in a copy, and one that was killed stays open until the next task.
 */
async function openOthers(
  owner: Owner,
  system: KernelClient,
  where: Where,
  own: string | null,
): Promise<RunSummary[]> {
  const listed = await owner.call("run.list", {
    open: true,
    // The most that the kernel lists: a run in the folder may stand behind many tries.
    limit: 500,
    ...(where.project.project_id === undefined
      ? { session_id: where.session }
      : { project_id: where.project.project_id }),
  });
  const others: RunSummary[] = [];
  for (const run of listed.runs) {
    if (run.run_id === own) continue;
    const { run_id, origin_id } = run;
    const folder =
      origin_id === "replay"
        ? (await system.call("run.get", { run_id })).contract.project.root
        : where.root;
    if (folder === where.root) others.push(run);
  }
  return others;
}

/**
 * The open runs that a rewind may not write beside. A rewind whose process was killed is lost: the kernel gives such a run to
 * `run.take_over` only once it is lost (about five seconds after the kill). It is then ended as cancelled, and the next rewind of its
 * target finishes what it did. A run that still has its worker, or any other run of the project, stays in the list.
 */
export async function busyOthers(
  owner: Owner,
  system: KernelClient,
  where: Where,
  own: string | null,
): Promise<{ run_id: string; goal: string }[]> {
  const busy: { run_id: string; goal: string }[] = [];
  for (const run of await openOthers(owner, system, where, own)) {
    if (!isRewind(run)) {
      busy.push(run);
      continue;
    }
    try {
      await system.call("run.take_over", { run_id: run.run_id });
    } catch {
      // Its worker is alive: this run is not lost, and it stays busy.
      busy.push(run);
      continue;
    }
    await system.call("run.cancel", {
      run_id: run.run_id,
      reason: "the rewind was cut off, and the next rewind of its target finishes what it did",
    });
  }
  return busy;
}

export function inUse(run_id: string): Refused {
  return new Refused(
    "ERR_IN_USE",
    `a run of this project is open (${shortId({ run_id })}): try again after that run has ended`,
  );
}

/** The folder, session and run where a rewind starts: the newest run of a session that changed a file, or the run named. */
async function whereOf(owner: Owner, system: KernelClient, typed: string): Promise<Where> {
  if (typed === "") throw new UsageError("name a session or a run");
  const session = await sessionOf(system, typed);
  const listed = await sessionRunsOf(owner, session);
  if (listed.runs.length > 0) {
    const latest = await lastChanged(system, listed.runs);
    if (latest === null) {
      throw new UsageError(
        listed.full
          ? `the newest ${SESSION_RUNS} runs of this session were not changed by the harness, and the older ones are not read`
          : "nothing of this session was changed by the harness",
      );
    }
    const run = await system.call("run.get", { run_id: latest });
    return {
      root: run.contract.project.root,
      session,
      run: latest,
      project: run.contract.project,
      part: isPart(run),
    };
  }
  // Of the last rewind too: that is how it is undone.
  const run_id = await findRun(system, typed, () => true);
  const run = await system.call("run.get", { run_id });
  return {
    root: run.contract.project.root,
    session: run.session_id,
    run: run_id,
    project: run.contract.project,
    part: isPart(run),
  };
}

/** The whole ID of a session of which somebody has typed the beginning, as `sessions` shows it. Any other word stays as it is. */
async function sessionOf(system: KernelClient, typed: string): Promise<string> {
  if (!typed.startsWith(SESSION)) return typed;
  const { sessions } = await system.call("ledger.session_list", { limit: SESSION_RUNS });
  const like = sessions.filter(({ session_id }) => session_id.startsWith(typed));
  const [only, second] = like;
  if (only === undefined || like.some(({ session_id }) => session_id === typed)) return typed;
  if (second !== undefined)
    throw new UsageError(`"${typed}" is the beginning of ${like.length} sessions. Type more of it`);
  return only.session_id;
}

/** How the ID of every session begins. */
const SESSION = "session-";

/** The runs of a session as the kernel lists them (the newest first, by its own time and tie-break), turned round: the oldest first.
 * Nothing is sorted here: the text of a time drops its zeros, so the text of two times is no order of them. */
export function byCreation<T>(runs: readonly T[]): T[] {
  return [...runs].reverse();
}

/** The events of one page of a record. An event is up to 64 KiB and one answer of the kernel is up to 4 MiB: 40 events always fit. */
const EVENTS_PAGE = 40;

/** How many runs of a session a rewind reads. The list has no page after them. */
const SESSION_RUNS = 500;

/** The newest run with a change of a file in its record, or null. `newest` is the list as the kernel gives it: the newest first. */
async function lastChanged(
  system: KernelClient,
  newest: readonly { run_id: string }[],
): Promise<string | null> {
  for (const { run_id } of newest) {
    if ((await eventsOf(system, run_id)).some(isFileEvent)) return run_id;
  }
  return null;
}

/** How many tasks before the one on the screen are looked at for one that changed files. */
const MOST_EARLIER = 20;

/**
 * The newest task before this run, in the same conversation and folder, of which something can still be brought back. Null when there is none.
 * It only looks: a person decides about the files of a task that is not the one in front of them.
 */
export async function earlierChange(owner: Owner, system: KernelClient, run_id: string) {
  const here = await system.call("run.get", { run_id });
  const { root } = here.contract.project;
  const session = here.session_id;
  const { runs } = await owner.call("run.list", { session_id: session, limit: SESSION_RUNS });
  const at = runs.findIndex((run) => run.run_id === run_id);
  if (at < 0) return null;
  for (const run of runs.slice(at + 1, at + 1 + MOST_EARLIER)) {
    if (isNoTask(run) || !(await eventsOf(system, run.run_id)).some(isFileEvent)) continue;
    // The whole task: also what a model did that another one has replaced.
    const task = await firstOf(system, await system.call("run.get", { run_id: run.run_id }));
    const records = await recordsFrom(owner, system, { session, root }, task.run_id);
    const plan = await planRewind(root, records, { session, run: task.run_id });
    if (plan.actions.length > 0) return { run_id: task.run_id, goal: task.contract.goal };
  }
  return null;
}

/** The runs of a session, as the kernel lists them, and whether the list is full: then older runs are not in it. */
async function sessionRunsOf(
  owner: Owner,
  session: string,
): Promise<{ runs: { run_id: string }[]; full: boolean }> {
  const runs = (await owner.call("run.list", { session_id: session, limit: SESSION_RUNS })).runs;
  return { runs, full: runs.length >= SESSION_RUNS };
}

/**
 * The runs of a session from the run where a rewind starts on, each with its events, oldest first. Without one: every run that is listed.
 * Only the runs that worked in this folder count: a conversation can go on in a copy of the project, and there the same names are other files.
 */
export async function recordsFrom(
  owner: Owner,
  system: KernelClient,
  { session, root }: Pick<Where, "session" | "root">,
  from?: string,
): Promise<RunRecord[]> {
  const { runs, full } = await sessionRunsOf(owner, session);
  const listed = byCreation(runs);
  const start = from === undefined ? 0 : listed.findIndex((run) => run.run_id === from);
  if (start < 0) {
    throw new UsageError(
      full && !runs.some((run) => run.run_id === from)
        ? `${from} is older than the newest ${SESSION_RUNS} runs of this session, and a rewind does not read older ones`
        : `${from} is not a run of ${session}`,
    );
  }
  const records: RunRecord[] = [];
  for (const { run_id } of listed.slice(start)) {
    const run = await system.call("run.get", { run_id });
    if (run.contract.project.root !== root) continue;
    const isOpen = !hasEnded(run);
    records.push({ runId: run_id, events: await eventsOf(system, run_id), isOpen });
  }
  return records;
}

/** A line about a part that came into the folder of its task. */
const isJoin = (event: { payload: unknown }): boolean =>
  isFileEvent(event) && (event.payload as { turn?: unknown }).turn === JOIN_TURN;

const isFileEvent = (event: { payload: unknown }): boolean => {
  const { phase } = event.payload as { phase?: unknown };
  return phase === BEGIN || phase === END;
};

async function eventsOf(system: KernelClient, run_id: string) {
  const all = [];
  for (let after_seq = 0; ; ) {
    const { events, last_seq, head_seq } = await system.call("run.events", {
      run_id,
      after_seq,
      limit: EVENTS_PAGE,
    });
    all.push(...events);
    if (last_seq >= head_seq || events.length === 0) return all;
    after_seq = last_seq;
  }
}

const emptyOf = (plan: Plan): Done => ({
  rewind: "",
  restored: [],
  removed: [],
  kept: plan.kept,
  unknown: plan.unknown,
  failed: [],
});

/** What a plan does, in words that are right for 0, 1 and 2 of each kind. A note of the path "." is a command, not a file. */
export function summaryOf(plan: Plan): string {
  const back = plan.actions.filter((action) => action.to !== null).length;
  const away = plan.actions.length - back;
  const files = plan.unknown.filter((note) => note.path !== ".").length;
  const commands = plan.unknown.length - files;
  const parts = [
    back > 0 ? `${count(back, "file")} back` : null,
    away > 0 ? `${count(away, "file")} taken away` : null,
    plan.kept.length > 0
      ? count(plan.kept.length, "file stays as it is", "files stay as they are")
      : null,
    files > 0 ? `${count(files, "file")} not touched` : null,
    commands > 0 ? `${count(commands, "command")} whose changes nobody knows` : null,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? NOTHING : parts.join(", ");
}

/** A run that a lead has begun for its task is a part of the task: the lead is its parent. */
const isPart = (run: { readonly parent_run_id?: string | null | undefined }): boolean =>
  (run.parent_run_id ?? null) !== null;

/** So many files are named to a person at a terminal, and so many that stay. */
const MOST_NAMES = 40;

/** `f2` before `f10`. */
const inOrder = new Intl.Collator("en", { numeric: true }).compare;

/** What a rewind will do to each file, and what it leaves alone. */
function effectLines(plan: Plan, look: Look, most: number): string[] {
  const files = plan.actions
    .map(({ path, to }) => ({ path, before: to === null ? "  away  " : "  back  " }))
    .sort((one, other) => one.before.localeCompare(other.before) || inOrder(one.path, other.path))
    .map(({ path, before }) => lineOf(before, path, look));
  return [...first(files, most), ...first(stayLines(plan, look), most)];
}

function first(lines: readonly string[], most: number): string[] {
  const left = lines.length - most;
  return left > 0
    ? [...lines.slice(0, most), `  … and ${count(left, "more", "more")}`]
    : [...lines];
}

/** The files that stay as they are, each with the reason. The path "." is for a command. */
const stayLines = ({ kept, unknown }: Pick<Plan, "kept" | "unknown">, look: Look): string[] => [
  ...kept.map(({ path, why }) => look.warn(lineOf("! kept ", `${path}: ${why}`, look))),
  ...unknown.map(({ path, why }) =>
    look.warn(
      path === "."
        ? lineOf("! not touched: ", why, look)
        : lineOf("! not touched ", `${path}: ${why}`, look),
    ),
  ),
];

/** The name of a file is a text of a stranger: a sign that nobody sees is written out, so that no two names look the same. */
const lineOf = (before: string, text: string, look: Look): string =>
  before +
  wrapped(everySign(text), look.width - before.length).replaceAll(
    "\n",
    `\n${" ".repeat(before.length)}`,
  );

function doneText(done: Done, look: Look, part: boolean): string {
  const lines = [
    look.good(
      `✓ brought back ${count(done.restored.length, "file")}, took away ${count(done.removed.length, "file")}. This rewind is ${done.rewind}: \`rewind ${done.rewind}\` brings those changes back.`,
    ),
    ...stayLines(done, look),
    ...done.failed.map((note) => look.bad(lineOf("✗ ", `${note.path}: ${note.why}`, look))),
    ...(part ? [look.warn(wrapped(`! ${PART_NOTE}`, look.width))] : []),
  ];
  return lines.join("\n");
}
