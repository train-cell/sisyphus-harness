/** What a run did, turn by turn, read back from its record. Nothing here is guessed: what the record does not say stays null. */
import {
  type BoardChange,
  type Evidence,
  isOutside,
  readPart,
  type WayChoice,
} from "@harness/orchestrator";
import type { ContractTypes, JsonValue, KernelClient } from "@harness/protocol";
import type { NearLimit, TakenEffort } from "@harness/runtime";
import type { StepOfRun } from "@harness/tools";
import { UsageError } from "../errors.ts";
import type { UsedPart } from "../parts/in-use.ts";
import { isNoTask } from "../runs.ts";
import { lastNear, nearIn } from "../show/near.ts";
import { STEPS, stepsIn } from "../show/steps.ts";
import type { Added } from "./adds.ts";
import type { AnswerSchema } from "./answer-schema.ts";
import type { SetOnce } from "./set-once.ts";

type RunEvent = ContractTypes["RunEvent"];
type Usage = ContractTypes["Usage"];
type Payload = { readonly [name: string]: JsonValue | undefined };

/** What the files with rules said, as digests. Those of the project by their path; the ones of the person have no path here. */
export interface RuleDigests {
  readonly own: readonly string[];
  readonly project: Readonly<Record<string, string>>;
}

/** What a run was given besides its contract. The run writes it down before it begins. */
export interface Setup {
  /** `provider/model`. */
  readonly model: string;
  /** The exact model as its server told it. Absent in the record of an older program. */
  readonly model_version?: string;
  /** With the version it is the exact model that was measured (plan J2). */
  readonly model_quantization?: string | null;
  /** The profile that the run worked with, and who made it. */
  readonly profile?: { readonly id: string; readonly source: string; readonly status: string };
  readonly is_local: boolean;
  /** A price is written down for the model. Absent in the record of an older program. */
  readonly has_price?: boolean;
  /** So many tokens the model reads at once. Null when nobody knows it, absent in the record of an older program. */
  readonly context_window?: number | null;
  /** How much the model worked on each answer. In a run that leads others what the person has said. Absent when nothing was said about it. */
  readonly effort?: TakenEffort;
  /** `provider/model` of whoever plans and reviews, in the record of a run that leads others. */
  readonly planner?: string;
  /** `provider/model` of whoever answers for the person, when it is another one. */
  readonly reviewer?: string;
  /** `provider/model` that the run may ask for advice. */
  readonly advisor?: string;
  /** Files whose words the model gets, below the project. The ones of the person have no path here. */
  readonly instructions: readonly string[];
  readonly own_instructions: number;
  /** What these files said then. Absent in the record of an older program. */
  readonly instructions_sha256?: RuleDigests;
  readonly skills: readonly string[];
  readonly tools: readonly string[];
  /** Tools of which the model has only the names until it asks. */
  readonly on_the_shelf: readonly string[];
  /** What each source adds to every request. Absent in the record of an older program. */
  readonly adds?: readonly Added[];
  /** The run had every switch off and nothing that was learned, whatever was stored (`--all-off`). */
  readonly all_off?: true;
  /** No word with `@` named a file in this run (`--no-attachments`). `resume` keeps that, and it is not asked again. */
  readonly no_attachments?: true;
  /** Nothing before a change was kept in this run (`--no-snapshots`). `resume` keeps that. */
  readonly no_snapshots?: true;
  /** Servers that the person had switched off (`--without-server`, `/mcp off`), by their names. `resume` keeps that. */
  readonly without_servers?: readonly string[];
  /** The run read the parts of a folder of a trial (`--parts`). Only that folder can give them again, and no path of it is kept. */
  readonly parts_trial?: true;
  /** What was set for this run only (`--set`). `resume` keeps that. */
  readonly set_once?: SetOnce;
  /** What the last answer has to fit (`--schema`). `resume` keeps that. */
  readonly answer_schema?: AnswerSchema;
  /** The tool web was on for this run only (`--web`). `resume` keeps that. */
  readonly web_now?: true;
  /** Nothing of the task was to leave this computer (`--local-only`). */
  readonly stays_home?: true;
  /** A helper or the advisor on another computer could be asked a question. The conversation itself has not left this one by that. */
  readonly asks_away?: true;
  /** The helper of a file that did the task (`@NAME`). */
  readonly as_helper?: string;
  /** The parts of the harness itself that the run worked with, each with its version. */
  readonly parts?: readonly UsedPart[];
}

export interface Call {
  readonly tool: string;
  readonly summary: string;
  /** Null when the record has no result. */
  readonly ok: boolean | null;
  readonly code: string | null;
  readonly ms: number | null;
}

export interface Turn {
  readonly number: number;
  readonly at: string;
  /** What the provider reported for the answer. Null when no answer came, and for words that the program said itself, as at the end of a team. */
  readonly usage: Usage | null;
  /** Requests that did not come through, with their reasons. */
  readonly retries: readonly string[];
  readonly calls: readonly Call[];
  /** Why the answer could not be used. */
  readonly refused: string | null;
  /** The conversation was shortened before this turn. */
  readonly was_shortened: boolean;
}

export interface Story {
  readonly setup: Setup | null;
  readonly turns: readonly Turn[];
  /** Times that another worker took the run over. */
  readonly takeovers: number;
  /** Rounds in which a failed check was given back to the model. */
  readonly repairs: number;
  /** How often the automatic review has said yes and no in the place of a person, and which models did. */
  readonly reviews: {
    readonly allowed: number;
    readonly refused: number;
    readonly by: readonly string[];
  };
  /** Questions to a person, as they were asked. */
  readonly questions: readonly string[];
  /** The entry of the session after which the run went on, and its turn. */
  readonly follows: { readonly entry: string | null; readonly turn: number } | null;
  /** The limit that stopped the run before a request, in the words of the kernel. */
  readonly limit: string | null;
  /** Limits that came near, each with the last that the run has said about it. */
  readonly near_limits: readonly NearLimit[];
  /** The run from which this one took the task over, and why. */
  readonly took_over: TookOver | null;
  /** How the task was worked on, when several agents did it, and why. */
  readonly way: WayChoice | null;
  /** The runs below this one that did a part of the task, in the order in which they began. */
  readonly agents: readonly Agent[];
  /** What a program of somebody else did, when this run was one start of it. */
  readonly outside: Outside | null;
  /** The list of steps that the model has kept, as it stood last. Empty without `tools.steps`. */
  readonly steps: readonly StepOfRun[];
}

export interface Outside {
  readonly worker: string;
  /** Null when it never began. */
  readonly program: string | null;
  /** Null when nobody has seen its end. */
  readonly ended: (Evidence & Readonly<Record<"stdout" | "stderr", Output>>) | null;
  /** Why its work does not count, whatever the checks say. */
  readonly problem: string | null;
}

interface Output {
  readonly evidence: string;
  readonly bytes: number;
}

export interface Agent {
  readonly run_id: string;
  /** Its part, or what else it was for. */
  readonly what: string;
  readonly outcome: "working" | "done" | "failed" | "unknown";
  /** Why it is not done. */
  readonly why: string | null;
}

export interface TookOver {
  readonly run_id: string;
  readonly kind: string;
  readonly notice: string;
}

const PAGE = 500;

/** What the last run of a conversation was given. Null when its first events are gone, or when it had not begun. */
export async function setupOfRun(
  kernel: Pick<KernelClient, "call">,
  run_id: string,
): Promise<Setup | null> {
  const { events } = await kernel.call("run.events", { run_id, after_seq: 0, limit: 20 });
  const found = events.find(({ payload }) => (payload as Payload).phase === "setup");
  return found === undefined ? null : (found.payload as unknown as Setup);
}

export async function storyOf(kernel: Pick<KernelClient, "call">, run_id: string): Promise<Story> {
  const events: RunEvent[] = [];
  for (let after_seq = 0; ; ) {
    const page = await kernel.call("run.events", { run_id, after_seq, limit: PAGE });
    if (page.reset !== undefined)
      throw new UsageError("the first events of this run are gone, so it cannot be told any more");
    events.push(...page.events);
    after_seq = page.last_seq;
    if (page.events.length === 0 || after_seq >= page.head_seq) return tell(events);
  }
}

/**
 * Whether what a conversation holds stays on this computer until the person names another place for it. A part that went to a program of
 * somebody else opened the way for that program only, and a question to a helper or to the advisor only for that question. Where the model of the
 * task works says then what was true for the rest.
 */
export function staysHere(
  { privacy }: Pick<ContractTypes["TaskContract"], "privacy">,
  { setup }: Pick<Story, "setup">,
): boolean {
  const { local_only, allowed_providers } = privacy;
  const wasOpenedForOthers = allowed_providers.some(isOutside) || setup?.asks_away === true;
  return local_only || (wasOpenedForOthers && setup?.is_local === true);
}

/** Why a run with `--local-only` has less than another one. */
export const AT_HOME =
  "because nothing of this conversation may leave this computer (--local-only)";

/**
 * Whether the word `--local-only` of an earlier message still holds. It holds for the conversation and not for one message, because what
 * came before goes along. Whoever names a model on another computer has let the words leave, and a new conversation is free of it. Without
 * a record nobody knows whether the person said it, so a task that the contract keeps on this computer keeps to it.
 */
export function keepsHome(
  { privacy }: Pick<ContractTypes["TaskContract"], "privacy">,
  { setup }: Pick<Story, "setup">,
  { isLocal }: { readonly isLocal: boolean },
): boolean {
  return isLocal && (setup === null ? privacy.local_only : setup.stays_home === true);
}

/** What the person hears when that word ends with the model that they have named. Null when it goes on, or was never said. */
export function homeEnds(
  { setup }: Pick<Story, "setup">,
  { isLocal, name }: { readonly isLocal: boolean; readonly name: string },
): string | null {
  if (setup?.stays_home !== true || isLocal) return null;
  return `--local-only ends here, because you have named ${name}, which is on another computer`;
}

/** Tokens of a conversation: what its last answer was asked with, and the answer itself. */
function heldBy(story: Story): number {
  const usage = story.turns.findLast((turn) => turn.usage !== null)?.usage;
  if (usage === undefined || usage === null) return 0;
  const { input_uncached_tokens: fresh, input_cached_tokens: cached, output_tokens: out } = usage;
  return (fresh ?? 0) + (cached ?? 0) + (out ?? 0);
}

/** The same for the conversation of a run, whoever has worked in it last. */
export async function heldIn(
  kernel: Pick<KernelClient, "call">,
  { run_id, session_id }: { readonly run_id: string; readonly session_id: string },
  story: Story,
): Promise<number> {
  if (story.way === null) return heldBy(story);
  // Who led the task asked no model, and neither did a rewind. The last one who worked in this conversation did.
  const { runs } = await kernel.call("run.list", { session_id, limit: 500 });
  const last = runs.find((run) => !isNoTask(run));
  return last === undefined || last.run_id === run_id
    ? 0
    : heldBy(await storyOf(kernel, last.run_id));
}

type Open<T> = { -readonly [K in keyof T]: T[K] extends readonly (infer I)[] ? I[] : T[K] };

function tell(events: readonly RunEvent[]): Story {
  const turns = new Map<number, Open<Turn>>();
  /** Turns in which a model was asked. */
  const asked = new Set<number>();
  const begun = new Map<string, { at: number; call: Open<Call> }>();
  let setup: Setup | null = null;
  let follows: Story["follows"] = null;
  let limit: string | null = null;
  const near: NearLimit[] = [];
  let took_over: TookOver | null = null;
  let way: WayChoice | null = null;
  let outside: Outside | null = null;
  let steps: readonly StepOfRun[] = [];
  let takeovers = 0;
  let repairs = 0;
  let isShortened = false;
  const questions: string[] = [];
  const reviews = { allowed: 0, refused: 0, by: new Set<string>() };
  const board: BoardChange[] = [];
  const turnAt = (number: number, at: string): Open<Turn> => {
    const known = turns.get(number);
    if (known !== undefined) return known;
    const turn = {
      number,
      at,
      usage: null,
      retries: [],
      calls: [],
      refused: null,
      was_shortened: false,
    };
    turns.set(number, turn);
    return turn;
  };
  for (const { event_type, ts_utc, payload: given } of events) {
    const payload = given as Payload;
    const number = typeof payload.turn === "number" ? payload.turn : 0;
    if (event_type === "tool_start") {
      const call = {
        tool: wordOf(payload.tool),
        summary: wordOf(payload.summary),
        ok: null,
        code: null,
        ms: null,
      };
      turnAt(number, ts_utc).calls.push(call);
      begun.set(`${number}/${payload.call}`, { at: Date.parse(ts_utc), call });
    } else if (event_type === "tool_result") {
      // A call that was refused has a result and no beginning.
      const known = begun.get(`${number}/${payload.call}`);
      const call = known?.call ?? {
        tool: wordOf(payload.tool),
        summary: "",
        ok: null,
        code: null,
        ms: null,
      };
      if (known === undefined) turnAt(number, ts_utc).calls.push(call);
      call.ok = payload.ok === true;
      call.code = wordOf(payload.code) || null;
      call.ms = known === undefined ? null : Math.max(0, Date.parse(ts_utc) - known.at);
    } else if (event_type === "approval_needed") {
      questions.push(wordOf(payload.summary));
    } else if (payload.phase === "setup") {
      setup = payload as unknown as Setup;
    } else if (payload.phase === "context") {
      if (payload.follows === undefined) isShortened = true;
      else follows = payload.follows as unknown as Story["follows"];
    } else if (payload.phase === "request") {
      asked.add(number);
      turnAt(number, ts_utc).was_shortened ||= isShortened;
      isShortened = false;
    } else if (payload.phase === "retry") {
      turnAt(number, ts_utc).retries.push(wordOf(payload.reason) || "unknown");
    } else if (payload.phase === "answer") {
      const turn = turnAt(number, ts_utc);
      const use = asked.has(number) ? (payload.use as unknown as { usage: Usage }) : undefined;
      turn.usage = use?.usage ?? null;
      turn.refused = wordOf(payload.refused) || null;
    } else if (payload.phase === "review") {
      if (payload.decision !== "allow" && payload.decision !== "deny") continue;
      reviews[payload.decision === "allow" ? "allowed" : "refused"] += 1;
      reviews.by.add(wordOf(payload.model));
    } else if (payload.phase === "no_budget") limit = wordOf(payload.limit) || null;
    else if (payload.phase === "near_limit") {
      const one = nearIn(payload);
      if (one !== null) near.push(one);
    } else if (payload.phase === "takeover")
      took_over = {
        run_id: wordOf(payload.run_id),
        kind: wordOf(payload.kind),
        notice: wordOf(payload.notice),
      };
    else if (payload.phase === "board") {
      const change = payload as unknown as BoardChange;
      if (change.change === "way") way = { way: change.way, by: change.by, why: change.why };
      else board.push(change);
    } else if (payload.phase === "external") outside = outsideAfter(outside, payload);
    else if (payload.phase === STEPS) steps = stepsIn(payload) ?? steps;
    else if (payload.phase === "resumed") takeovers += 1;
    else if (payload.phase === "repair") repairs += 1;
  }
  return {
    setup,
    // The last words of such a program stand in the record as an answer, and no model of ours has given it.
    turns: outside === null ? [...turns.values()].sort((a, b) => a.number - b.number) : [],
    takeovers,
    repairs,
    reviews: { ...reviews, by: [...reviews.by] },
    questions,
    follows,
    limit,
    near_limits: lastNear(near),
    took_over,
    way,
    agents: agentsOn(board),
    outside,
    steps,
  };
}

function outsideAfter(before: Outside | null, payload: Payload): Outside {
  const worker = wordOf(payload.worker);
  const program = wordOf(payload.program) || (before?.program ?? null);
  const problem = wordOf(payload.problem) || wordOf(payload.why) || null;
  const ended = payload.step === "ended" ? (payload as unknown as Outside["ended"]) : null;
  return { worker, program, ended, problem };
}

function agentsOn(changes: readonly BoardChange[]): Agent[] {
  const titles = new Map<string, string>();
  const agents: Open<Agent>[] = [];
  /** The last one of each part or step. */
  const newest = new Map<string, Open<Agent>>();
  const begins = (key: string, run_id: string, what: string) => {
    const agent: Open<Agent> = { run_id, what, outcome: "working", why: null };
    newest.set(key, agent);
    agents.push(agent);
  };
  const ends = (key: string, outcome: Agent["outcome"], why: string | null) => {
    const agent = newest.get(key);
    if (agent !== undefined) Object.assign(agent, { outcome, why });
  };
  for (const change of changes) {
    if (change.change === "card") titles.set(change.card.id, change.card.title);
    else if (change.change === "take")
      begins(change.card, change.run_id, `${change.card}: ${titles.get(change.card) ?? ""}`);
    else if (change.change === "accept") ends(change.card, "done", null);
    else if (change.change === "return" || change.change === "give_up")
      ends(change.card, "failed", change.why);
    else if (change.change === "uncertain") ends(change.card, "unknown", change.why);
    else if (change.change === "step") {
      const part = readPart(change.key);
      begins(change.key, change.run_id, part === null ? change.key : `a look at ${part}`);
    } else if (change.change === "step_end") {
      const { ok, text } = change.result;
      ends(change.key, ok ? "done" : "failed", ok ? null : text);
    }
  }
  return agents;
}

const wordOf = (value: JsonValue | undefined): string => (typeof value === "string" ? value : "");
