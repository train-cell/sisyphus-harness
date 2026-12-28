/** How each conversation stands: whether it waits for the person, works, has lost its program, or has ended. Three lists tell it. */

import type { ApprovalQuestion, KernelClient, MethodResults, RunSummary } from "@harness/protocol";
import { ASIDE } from "@harness/runtime";
import type { AskedWords } from "@harness/tools";
import { readTakenOut, type TakenOut } from "../archive.ts";
import type { Names } from "../names.ts";
import { hasEnded, isNoTask, NO_MODEL } from "../runs.ts";
import { TRIAL_SURFACE } from "../work/begin.ts";
import { openAsk } from "./asked.ts";

type Session = MethodResults["ledger.session_list"]["sessions"][number];

/** A run that has said nothing for so long is told as quiet: its model may think, or its command may run. */
const QUIET_MS = 2 * 60_000;
const MOST = 500;

export interface OpenQuestion {
  readonly code: string;
  readonly summary: string;
  readonly expires_at_utc: string;
}

export interface Standing {
  readonly state: "waits" | "gone" | "works" | "quiet" | "paused" | "ended" | "empty";
  /** The newest task of the conversation. */
  readonly run: RunSummary | null;
  readonly questions: readonly OpenQuestion[];
  /** What the model asks in words. Whatever a person says to the conversation is the answer. */
  readonly asks: AskedWords | null;
}

export interface Conversations {
  /** `name`: what the person calls it, or null. */
  readonly sessions: readonly (Session & {
    readonly now: Standing;
    readonly name: string | null;
  })[];
  /** Questions that belong to no conversation of the list, for example one about a change of the harness. */
  readonly questions: readonly OpenQuestion[];
}

/**
 * Which conversations a list shows. `usual`: all but those taken out of the lists (`sessions archive`). `archived`: only those. One comes back
 * by itself when a run has begun in it since, and when it waits for the person, because its question would be out of the list with it.
 */
export interface Archive {
  readonly taken: TakenOut;
  readonly view: "usual" | "archived";
}

const NOTHING_ARCHIVED: Archive = { taken: new Map(), view: "usual" };

/** The conversations that are out of every list now: the command, the terminal, the page, a phone and an editor all ask here. */
export async function outOfLists(
  appHome: string,
  systemOf: () => Promise<Pick<KernelClient, "call">>,
): Promise<ReadonlySet<string>> {
  const taken = await readTakenOut(appHome);
  if (taken.size === 0) return new Set();
  const archive = { taken, view: "archived" } as const;
  const now = Date.now();
  const { sessions } = await conversations(await systemOf(), undefined, now, new Map(), archive);
  return new Set(sessions.map(({ session_id }) => session_id));
}

/** Those that wait for the person first, then those whose program is gone, those at work, and the rest, each part with the last used first. */
export async function conversations(
  system: Pick<KernelClient, "call">,
  project_id: string | undefined,
  nowMs: number,
  names: Names = new Map(),
  archive: Archive = NOTHING_ARCHIVED,
): Promise<Conversations> {
  const of = project_id === undefined ? {} : { project_id };
  const [{ sessions }, open, recent, asked] = await Promise.all([
    system.call("ledger.session_list", { ...of, limit: MOST }),
    system.call("run.list", { ...of, open: true, limit: MOST }),
    system.call("run.list", { ...of, limit: MOST }),
    system.call("trust.approval_list", {}),
  ]);
  const runs = new Map([...recent.runs, ...open.runs].map((run) => [run.run_id, run]));
  const tasks = new Map<string, RunSummary[]>();
  const helped = new Set<string>();
  for (const run of runs.values()) {
    // Another model that takes a task over goes on in the same conversation, below the run that it follows.
    const isHelp =
      run.parent_run_id !== null && runs.get(run.parent_run_id)?.session_id !== run.session_id;
    if (isHelp) helped.add(run.session_id);
    else if (!isNoTask(run)) tasks.set(run.session_id, [...(tasks.get(run.session_id) ?? []), run]);
  }
  const waiting = new Map<string, OpenQuestion[]>();
  const loose: OpenQuestion[] = [];
  const shown = new Set(sessions.map(({ session_id }) => session_id));
  for (const question of asked.questions) {
    const session = sessionOf(question, runs);
    // Whoever asks for one project hears nothing of the others.
    if (session === null || !shown.has(session)) {
      if (project_id === undefined) loose.push(openQuestion(question));
    } else waiting.set(session, [...(waiting.get(session) ?? []), openQuestion(question)]);
  }
  const talks = sessions
    // Nobody has talked in the conversation of a trial, nor in that of an agent that helps another one.
    .filter(({ surface, session_id }) => surface !== TRIAL_SURFACE && !session_id.startsWith(ASIDE))
    .filter(({ session_id }) => tasks.has(session_id) || !helped.has(session_id))
    // No program was ever at work there, so none is gone, and there is nothing to go on with. A question would still be one.
    .filter(
      ({ model_profile, session_id }) => model_profile !== NO_MODEL || waiting.has(session_id),
    );
  const listed = await Promise.all(
    talks.map(async (session) => {
      const { session_id } = session;
      const stands = standingOf(tasks.get(session_id) ?? [], waiting.get(session_id) ?? [], nowMs);
      const now = await withAsk(system, stands);
      return { ...session, now, name: names.get(session_id) ?? null };
    }),
  );
  const back = await workedSince(system, archive.taken, shown, recent.runs);
  const isOut = ({ session_id, now }: (typeof listed)[number]) =>
    archive.taken.has(session_id) && !back.has(session_id) && now.state !== "waits";
  return {
    sessions: listed
      .filter((one) => isOut(one) === (archive.view === "archived"))
      .toSorted((a, b) => rank(a.now) - rank(b.now)),
    // Of the conversations that are out of the lists nothing is asked for here: a question of none of them is no question of the list.
    questions: archive.view === "archived" ? [] : loose,
  };
}

/**
 * The conversations in which a run has begun after they were taken out. `newest` are the newest runs of all: only when they do not go back as far
 * as that moment, the conversation is asked for its own newest one.
 */
async function workedSince(
  system: Pick<KernelClient, "call">,
  taken: TakenOut,
  shown: ReadonlySet<string>,
  newest: readonly RunSummary[],
): Promise<ReadonlySet<string>> {
  const last = new Map<string, number>();
  // The newest one stands first.
  for (const { session_id, created_at } of newest)
    if (!last.has(session_id)) last.set(session_id, Date.parse(created_at));
  const reachesTo =
    newest.length < MOST ? Number.NEGATIVE_INFINITY : Date.parse(newest.at(-1)?.created_at ?? "");
  const back = await Promise.all(
    [...taken].map(async ([session_id, since]) => {
      if (!shown.has(session_id)) return [];
      const known = last.get(session_id);
      if (known === undefined && since < reachesTo) {
        const { runs } = await system.call("run.list", { session_id, limit: 1 });
        return runs.some(({ created_at }) => Date.parse(created_at) > since) ? [session_id] : [];
      }
      return known !== undefined && known > since ? [session_id] : [];
    }),
  );
  return new Set(back.flat());
}

const RANK: readonly Standing["state"][] = ["waits", "gone", "works", "quiet", "paused"];
const rank = ({ state }: Standing): number =>
  RANK.includes(state) ? RANK.indexOf(state) : RANK.length;

/** The question of a helper belongs to the conversation of the task that it helps. */
function sessionOf(
  { approval }: ApprovalQuestion,
  runs: ReadonlyMap<string, RunSummary>,
): string | null {
  let run = runs.get(approval.run_id ?? "");
  while (run !== undefined && run.parent_run_id !== null) {
    const above = runs.get(run.parent_run_id);
    if (above === undefined) break;
    run = above;
  }
  return run?.session_id ?? null;
}

const openQuestion = ({ approval, short_code }: ApprovalQuestion): OpenQuestion => ({
  code: short_code,
  summary: approval.summary,
  expires_at_utc: approval.expires_at_utc,
});

/** A run whose model waits for words is at work for the kernel. Only its record says that it waits for the person. */
async function withAsk(system: Pick<KernelClient, "call">, now: Standing): Promise<Standing> {
  if (now.run === null || (now.state !== "works" && now.state !== "quiet")) return now;
  const asks = await openAsk(system, now.run.run_id);
  return asks === null ? now : { ...now, state: "waits", asks };
}

function standingOf(
  runs: readonly RunSummary[],
  questions: readonly OpenQuestion[],
  nowMs: number,
): Standing {
  const newest = runs.toSorted((a, b) => (a.created_at < b.created_at ? 1 : -1));
  const run = newest.find((one) => !hasEnded(one)) ?? newest[0] ?? null;
  const told = (state: Standing["state"]): Standing => ({ state, run, questions, asks: null });
  if (questions.length > 0) return told("waits");
  if (run === null) return told("empty");
  if (hasEnded(run)) return told("ended");
  // The question of a run in one of these states may be one that no list has, such as an action whose end nobody knows.
  if (["waiting_input", "waiting_approval", "reconciling"].includes(run.state))
    return told("waits");
  if (run.is_lost) return told("gone");
  if (run.state === "paused") return told("paused");
  return told(nowMs - Date.parse(run.updated_at) > QUIET_MS ? "quiet" : "works");
}
