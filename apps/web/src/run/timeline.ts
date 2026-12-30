/**
 * What the page knows of a run from its events alone (plan H13: one reducer applies them in their order). The same events give the same
 * timeline, so a run that is opened again looks the same as one that was watched. Nothing here has words of a language.
 */
import type { ResetReason, RunEvent, StreamMessage } from "@harness/bff/wire";
import { plain } from "../ui/text.ts";

type Payload = Readonly<Record<string, unknown>>;

export interface Call {
  readonly kind: "call";
  readonly id: string;
  readonly tool: string;
  /** What the call does, in the words of the tool. Null when it was refused before anybody could say it. */
  readonly summary: string | null;
  /** A script has called it, not the model itself. */
  readonly isInside: boolean;
  readonly at: number;
  /** `unknown`: nobody could say any more how it ended. */
  readonly state: "running" | "done" | "failed" | "unknown";
  readonly code: string | null;
  readonly ms: number | null;
  /** The record keeps the whole answer of the tool under this handle. */
  readonly answer: string | null;
}

export interface Checked {
  readonly kind: "check";
  readonly id: string;
  readonly name: string;
  readonly outcome: string;
  readonly detail: string;
  readonly isRequired: boolean;
  readonly evidence: string | null;
}

/** What the page says itself about the course of a run. */
export type Remark =
  | "resumed"
  | "retry"
  | "waits"
  | "queues"
  | "holds_back"
  | "puts_out"
  | "loaded_unknown"
  | "pictures_left"
  | "other_key"
  | "no_key"
  | "attached"
  | "not_attached"
  | "near_run"
  | "near_provider"
  | "near_day"
  | "near_month"
  | "refused"
  | "message_refused"
  | "run_refused"
  | "repair"
  | "reconciled"
  | "waiting_input"
  | "paused"
  | "reconciling"
  | "error"
  | "other";

export type Item =
  | {
      readonly kind: "text";
      readonly id: string;
      readonly text: string;
      readonly isOpen: boolean;
      /** The words themselves are not kept any more, and the whole answer stands under this handle. */
      readonly answer: string | null;
    }
  /** A message of a person that has reached the run. */
  | { readonly kind: "person"; readonly id: string; readonly message: string | null }
  | Call
  | Checked
  | {
      readonly kind: "asked";
      readonly id: string;
      /** Null for a question that only the terminal of the run can answer. */
      readonly approval: string | null;
      readonly summary: string;
    }
  /** The model asks the person in words. An answer is a message for the run. */
  | {
      readonly kind: "asks";
      readonly id: string;
      readonly question: string;
      readonly choices: readonly string[];
      /** The run waits for the answer. */
      readonly isOpen: boolean;
    }
  | {
      readonly kind: "remark";
      readonly id: string;
      readonly remark: Remark;
      readonly detail: string;
      /** A time that belongs to it, for the clock and the language of the page. */
      readonly until?: string;
    }
  | { readonly kind: "gap"; readonly id: string; readonly why: ResetReason; readonly to: number };

export type Doing =
  | {
      readonly what:
        | "nothing"
        | "begins"
        | "thinks"
        | "waits"
        | "queues"
        | "writes"
        | "works"
        | "checks"
        | "asks";
    }
  | { readonly what: "calls"; readonly summary: string; readonly far?: Far };

/** How far a long call is, as whoever does it says. */
export interface Far {
  readonly done: number;
  readonly of: number | null;
  readonly text: string;
}

export interface Spent {
  readonly turns: number;
  readonly tokens: number;
  readonly cost: number;
  /** False when a server has not said how much an answer was: the runtime guesses then, rather too high. */
  readonly isCounted: boolean;
  readonly isCostKnown: boolean;
}

/** With what the run works. Null: the record does not say it. */
export interface Model {
  /** `provider/model`. */
  readonly name: string | null;
  readonly isLocal: boolean;
  /** False for a model of this computer for which nobody has written a price down. Then no money can run out. */
  readonly hasPrice: boolean;
  /** So many tokens it reads at once. */
  readonly window: number | null;
  /** So many were in its last request and the answer to it. */
  readonly used: number | null;
  /** False when the server of the model has not said it: then it is the most that it can have been. */
  readonly isCounted: boolean;
}

const STEP_STATES = ["open", "now", "done", "dropped"] as const;
export interface StepOfRun {
  readonly text: string;
  readonly state: (typeof STEP_STATES)[number];
}

export interface Timeline {
  readonly items: readonly Item[];
  /** Where the calls stand that have not ended. */
  readonly open: Readonly<Record<string, number>>;
  readonly cursor: number;
  readonly doing: Doing;
  readonly spent: Spent;
  readonly model: Model;
  /** The last outcome of each check of this round. */
  readonly checks: readonly Checked[];
  /** The list that the model keeps of its task, as it stands. Empty when it keeps none. */
  readonly steps: readonly StepOfRun[];
  /** The run has ended with this. */
  readonly end: string | null;
  /** The number of the last event after which the files, or the record of the run, may be different. */
  readonly files: number;
  readonly record: number;
}

export const NOTHING: Timeline = {
  items: [],
  open: {},
  cursor: 0,
  doing: { what: "nothing" },
  spent: { turns: 0, tokens: 0, cost: 0, isCounted: true, isCostKnown: true },
  model: { name: null, isLocal: false, hasPrice: true, window: null, used: null, isCounted: true },
  checks: [],
  steps: [],
  end: null,
  files: 0,
  record: 0,
};

/** Tools that cannot change a file. */
const LOOKING = new Set([
  "read",
  "search",
  "code_search",
  "code_impact",
  "find_references",
  "run_status",
]);

export function reduce(before: Timeline, batch: readonly StreamMessage[]): Timeline {
  const now = new Draft(before);
  for (const message of batch) {
    if (message.type === "event") now.event(message.event);
    else if (message.type === "reset") now.gap(message.why, message.cursor);
  }
  return now.done();
}

type Open<T> = { -readonly [K in keyof T]: T[K] };

/** One batch at work. Only the list is new for each batch: an item that stays the same stays the same object, and is not drawn again. */
class Draft {
  readonly #to: Open<Timeline>;
  readonly #items: Item[];
  readonly #open: Record<string, number>;

  constructor(before: Timeline) {
    this.#items = [...before.items];
    this.#open = { ...before.open };
    this.#to = { ...before };
  }

  done(): Timeline {
    return { ...this.#to, items: this.#items, open: this.#open };
  }

  /** The events up to `cursor` are not coming. What was open before them has ended without anybody here seeing it. */
  gap(why: ResetReason, cursor: number): void {
    if (cursor <= this.#to.cursor) return;
    this.#closeText();
    this.#loseCalls();
    this.#items.push({ kind: "gap", id: `gap-${cursor}`, why, to: cursor });
    this.#to.cursor = cursor;
    this.#to.files = cursor;
    this.#to.record = cursor;
  }

  event({ run_seq, event_type, payload, ts_utc }: RunEvent): void {
    // The server drops what comes twice. A second look costs nothing, and a word that stands there twice would be a lie.
    if (run_seq <= this.#to.cursor) return;
    this.#to.cursor = run_seq;
    // Something goes on after a question, so somebody has answered it, here or in the terminal.
    if (this.#to.doing.what === "asks") this.#to.record = run_seq;
    const values = payload as Payload;
    const id = `${run_seq}`;
    switch (event_type) {
      case "token_delta":
        this.#write(id, values);
        break;
      case "tool_start":
        this.#starts(id, `${values.turn}/${values.call}`, values, false, ts_utc);
        break;
      case "tool_result":
        this.#stops(id, `${values.turn}/${values.call}`, values, false, ts_utc);
        break;
      case "status":
        this.#status(id, values, ts_utc);
        break;
      case "approval_needed":
        this.#closeText();
        this.#items.push({
          kind: "asked",
          id,
          approval: textOf(values.approval_id) || null,
          summary: plain(textOf(values.summary)),
        });
        this.#to.doing = { what: "asks" };
        this.#to.record = run_seq;
        break;
      case "done":
      case "error":
        this.#ends(id, values);
        break;
      case "diff_preview":
        this.#to.files = run_seq;
        break;
      default:
        this.#say(id, "other", textOf(event_type));
    }
  }

  #status(id: string, payload: Payload, at: string): void {
    const { cursor } = this.#to;
    switch (payload.phase) {
      case "setup":
        this.#to.model = {
          name: plain(textOf(payload.model)) || null,
          isLocal: payload.is_local === true,
          // The record of an older program does not say it.
          hasPrice: payload.is_local !== true || payload.has_price === true,
          window: typeof payload.context_window === "number" ? payload.context_window : null,
          used: this.#to.model.used,
          isCounted: this.#to.model.isCounted,
        };
        break;
      case "context":
      case "steered":
        break;
      case "asks":
        this.#asks(id, payload);
        break;
      case "steps":
        this.#to.steps = stepsIn(payload.steps);
        break;
      case "asks_over":
        this.#closeAsks();
        this.#to.doing = { what: "works" };
        break;
      case "started":
        this.#to.doing = { what: "begins" };
        this.#to.record = cursor;
        break;
      case "resumed":
        if (payload.drop_text === true) this.#dropText();
        this.#loseCalls();
        this.#closeAsks();
        this.#say(id, "resumed");
        this.#to.end = null;
        this.#to.record = cursor;
        break;
      case "request":
        this.#to.spent = { ...this.#to.spent, turns: Number(payload.turn) || 0 };
        this.#to.doing = { what: "thinks" };
        break;
      case "aside":
        this.#uses(payload.use);
        break;
      case "answer":
        this.#answered(id, payload);
        break;
      case "retry":
        if (payload.drop_text === true) this.#dropText();
        this.#uses(payload.use);
        this.#again(id, payload);
        break;
      case "waits_for_turn":
        this.#queues(id, payload);
        break;
      case "puts_out":
        if (payload.below === undefined)
          this.#say(id, "puts_out", wordsOf(payload.loaded).join(", "));
        break;
      case "loaded_unknown":
        if (payload.below === undefined) this.#say(id, "loaded_unknown");
        break;
      case "has_turn":
        if (this.#to.doing.what === "queues") this.#to.doing = { what: "thinks" };
        break;
      case "attached": {
        const went = wordsOf(payload.went);
        if (went.length > 0) this.#say(id, "attached", went.join(", "));
        for (const [nth, why] of wordsOf(payload.stayed).entries())
          this.#say(`${id}/${nth}`, "not_attached", why);
        break;
      }
      case "near_limit": {
        const { limit } = payload;
        if (limit === "run" || limit === "provider" || limit === "day" || limit === "month")
          this.#say(id, `near_${limit}`, howNear(payload));
        break;
      }
      case "input":
        // Only what a person has written. The rest are notes of the harness to the model.
        if (textOf(payload.delivers) !== "" && payload.role === "steer") {
          this.#closeText();
          this.#items.push({ kind: "person", id, message: firstHandle(payload.message) });
        }
        break;
      case "prompt_refused":
        // Without a message that waited it was a note of the harness, and nobody misses it.
        if (textOf(payload.delivers) !== "")
          this.#say(id, "message_refused", plain(textOf(payload.reason)));
        break;
      case "run_refused":
        this.#say(id, "run_refused", plain(textOf(payload.reason)));
        break;
      case "call_progress":
        this.#goesOn(payload);
        break;
      case "inside_call":
        this.#starts(id, `${payload.parent}/${payload.inside}`, payload, true, at);
        break;
      case "inside_result":
        this.#stops(id, `${payload.parent}/${payload.inside}`, payload, true, at);
        break;
      case "verifying":
        this.#to.doing = { what: "checks" };
        this.#to.checks = [];
        this.#to.record = cursor;
        break;
      case "check":
        this.#check(id, payload);
        break;
      case "answer_form":
      case "repair":
        this.#say(id, "repair", `${Number(payload.round) || ""}`);
        break;
      case "reconciled":
        // Without a new state nobody has looked: a call was never begun, and its line says so.
        if (textOf(payload.state) !== "") this.#say(id, "reconciled");
        this.#to.files = cursor;
        this.#to.record = cursor;
        break;
      default:
        this.#state(id, textOf(payload.state));
    }
  }

  /** States in which somebody has to do something. */
  #state(id: string, state: string): void {
    this.#to.record = this.#to.cursor;
    if (state === "waiting_input" || state === "paused" || state === "reconciling")
      this.#say(id, state);
  }

  /** The request goes out once more: later, when a limit is over, with fewer pictures, with another key of the provider, or as it was. */
  #again(id: string, { until, pictures_left, reason, key, instead_of }: Payload): void {
    const isOther = typeof key === "string" && typeof instead_of === "string";
    if (isOther)
      this.#say(
        `${id}:key`,
        reason === "provider_not_allowed" ? "no_key" : "other_key",
        `${instead_of} → ${key}`,
      );
    if (typeof until === "string" && !Number.isNaN(Date.parse(until))) {
      this.#closeText();
      this.#items.push({ kind: "remark", id, remark: "waits", detail: "", until });
      this.#to.doing = { what: "waits" };
    } else if (typeof pictures_left === "number" && pictures_left > 0)
      this.#say(id, "pictures_left", `${pictures_left}`);
    else if (!isOther) this.#say(id, "retry", textOf(reason).replaceAll("_", " "));
  }

  /** Another task asks the model of this computer. The run says it once, however often it waits, and an agent of it says it in its own row. */
  #queues(id: string, { below, loaded }: Payload): void {
    if (below !== undefined) return;
    const names = wordsOf(loaded).join(", ");
    const remark = names === "" ? "queues" : "holds_back";
    if (!this.#items.some((item) => item.kind === "remark" && item.remark === remark))
      this.#say(id, remark, names);
    this.#to.doing = { what: "queues" };
  }

  #asks(id: string, { question, choices }: Payload): void {
    this.#closeText();
    this.#closeAsks();
    const words = wordsOf(choices);
    this.#items.push({
      kind: "asks",
      id,
      question: plain(textOf(question)),
      choices: words,
      isOpen: true,
    });
    this.#to.doing = { what: "asks" };
  }

  /** One question is open at a time. The result of a call says nothing about it: that of the one before can come after it has begun. */
  #closeAsks(): void {
    const at = this.#items.findLastIndex((item) => item.kind === "asks" && item.isOpen);
    const open = this.#items[at];
    if (open?.kind === "asks") this.#items[at] = { ...open, isOpen: false };
  }

  #ends(id: string, payload: Payload): void {
    this.#closeText();
    this.#loseCalls();
    this.#closeAsks();
    const state = textOf(payload.terminal_state);
    if (state === "") this.#say(id, "error", plain(textOf(payload.message)));
    this.#to.end = state === "" ? "failed" : state;
    this.#to.doing = { what: "nothing" };
    this.#to.files = this.#to.cursor;
    this.#to.record = this.#to.cursor;
  }

  #check(id: string, payload: Payload): void {
    this.#closeText();
    const check: Checked = {
      kind: "check",
      id,
      name: plain(textOf(payload.check_id)),
      outcome: textOf(payload.outcome),
      detail: plain(textOf(payload.detail)),
      isRequired: payload.required === true,
      evidence: textOf(payload.evidence) || null,
    };
    this.#items.push(check);
    this.#to.checks = [...this.#to.checks.filter(({ name }) => name !== check.name), check];
    // A check is a command, and a command can write.
    this.#to.files = this.#to.cursor;
  }

  #answered(id: string, payload: Payload): void {
    const last = this.#items.at(-1);
    const answer = firstHandle(payload.message);
    // The pieces of an old answer are gone, and what stands here is only a part or nothing. The whole answer is still kept.
    if (last?.kind === "text" && last.isOpen) {
      const isCut = last.answer !== null;
      this.#items[this.#items.length - 1] = {
        ...last,
        text: isCut ? "" : last.text,
        answer: isCut ? answer : null,
        isOpen: false,
      };
    }
    this.#uses(payload.use);
    if (typeof payload.refused === "string") this.#say(id, "refused", plain(payload.refused));
    this.#to.doing = { what: "works" };
  }

  #uses(use: unknown): void {
    const { tokens, cost, usage } = (use ?? {}) as {
      tokens?: number;
      cost?: number;
      usage?: Record<string, unknown>;
    };
    const isCounted = usage?.input_uncached_tokens != null && usage.output_tokens != null;
    const counted =
      Number(usage?.input_uncached_tokens) +
      (Number(usage?.input_cached_tokens) || 0) +
      Number(usage?.output_tokens);
    // A request that has reached nobody has used nothing, and says nothing about the one before it.
    if (isCounted || Number(tokens) > 0)
      this.#to.model = {
        ...this.#to.model,
        used: isCounted ? counted : Number(tokens),
        isCounted,
      };
    const { spent } = this.#to;
    this.#to.spent = {
      ...spent,
      tokens: spent.tokens + (Number(tokens) || 0),
      cost: spent.cost + (Number(cost) || 0),
      isCounted: spent.isCounted && (isCounted || !(Number(tokens) > 0)),
      isCostKnown:
        spent.isCostKnown && (usage?.cost_usd != null || usage?.cost_source === "local_unpriced"),
    };
  }

  #starts(id: string, key: string, payload: Payload, isInside: boolean, at: string): void {
    this.#closeText();
    const tool = plain(textOf(payload.tool));
    const summary = plain(textOf(payload.summary)) || tool;
    this.#open[key] = this.#items.length;
    this.#items.push({
      kind: "call",
      id,
      tool,
      summary,
      isInside,
      at: Date.parse(at),
      state: "running",
      code: null,
      ms: null,
      answer: null,
    });
    this.#to.doing = { what: "calls", summary };
  }

  #goesOn({ done, of, text, turn, call, parent, inside, tool }: Payload): void {
    if (typeof done !== "number" || !Number.isFinite(done)) return;
    const key = inside === undefined ? `${turn}/${call}` : `${parent}/${inside}`;
    const begun = this.#items[this.#open[key] ?? -1];
    const known = begun?.kind === "call" ? begun.summary : null;
    const isKnown = typeof of === "number" && of > 0;
    const far = { done, of: isKnown ? of : null, text: plain(textOf(text)) };
    this.#to.doing = { what: "calls", summary: known ?? plain(textOf(tool)), far };
  }

  #stops(id: string, key: string, payload: Payload, isInside: boolean, at: string): void {
    const isOk = payload.ok === true;
    const index = this.#open[key];
    const begun = index === undefined ? undefined : this.#items[index];
    const tool = plain(textOf(payload.tool));
    const call: Call =
      begun?.kind === "call"
        ? begun
        : {
            kind: "call",
            id,
            tool,
            summary: isOk ? tool : null,
            isInside,
            at: Date.parse(at),
            state: "running",
            code: null,
            ms: null,
            answer: null,
          };
    const ended: Call = {
      ...call,
      state: isOk ? "done" : "failed",
      code: isOk ? null : plain(textOf(payload.code)) || null,
      ms: typeof payload.ms === "number" ? payload.ms : Math.max(0, Date.parse(at) - call.at),
      answer: firstHandle(payload.message),
    };
    if (index === undefined) {
      this.#closeText();
      this.#items.push(ended);
    } else this.#items[index] = ended;
    delete this.#open[key];
    if (!LOOKING.has(tool)) this.#to.files = this.#to.cursor;
    this.#to.doing = { what: "works" };
  }

  #write(id: string, payload: Payload): void {
    const text = textOf(payload.text);
    const isGone = payload.pruned === true;
    const last = this.#items.at(-1);
    if (last?.kind === "text" && last.isOpen) {
      // Two pieces can have the halves of one order to a terminal, so the whole text is cleaned where it is shown.
      this.#items[this.#items.length - 1] = {
        ...last,
        text: last.text + text,
        answer: isGone ? "" : last.answer,
      };
    } else if (text !== "" || isGone)
      this.#items.push({ kind: "text", id, text, isOpen: true, answer: isGone ? "" : null });
    this.#to.doing = { what: "writes" };
  }

  #say(id: string, remark: Remark, detail = ""): void {
    this.#closeText();
    this.#items.push({ kind: "remark", id, remark, detail });
  }

  #closeText(): void {
    const last = this.#items.at(-1);
    if (last?.kind === "text" && last.isOpen)
      this.#items[this.#items.length - 1] = { ...last, isOpen: false };
  }

  /** Whoever says everything again would say it twice. */
  #dropText(): void {
    const last = this.#items.at(-1);
    if (last?.kind === "text" && last.isOpen) this.#items.pop();
  }

  #loseCalls(): void {
    for (const [key, index] of Object.entries(this.#open)) {
      const call = this.#items[index];
      if (call?.kind === "call") this.#items[index] = { ...call, state: "unknown" };
      delete this.#open[key];
    }
  }
}

const textOf = (value: unknown): string => (typeof value === "string" ? value : "");
const firstHandle = (handles: unknown): string | null =>
  Array.isArray(handles) ? textOf(handles[0]) || null : null;

/** A number of any language: a point in 150.000 is not a point everywhere. */
const grouped = (value: number): string => `${value}`.replace(/\B(?=(\d{3})+$)/g, "\u00a0");

/** A list of words of somebody else. */
const wordsOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.map((one) => plain(textOf(one))).filter((one) => one !== "") : [];

/** How much of a limit is used. A phone gets only the share. */
function howNear({ percent, what, spent, most }: Payload): string {
  const share = `${Number(percent) || 0}%`;
  if (typeof spent !== "number" || typeof most !== "number") return share;
  return what === "money"
    ? `${share} ($${spent.toFixed(2)} / $${most.toFixed(2)})`
    : `${share} (${grouped(spent)} / ${grouped(most)} tokens)`;
}

/** The record can come from another program, so only what is a step counts. The harness keeps at most 20. */
function stepsIn(given: unknown): StepOfRun[] {
  if (!Array.isArray(given)) return [];
  return given.slice(0, 20).flatMap((one: Payload | null) => {
    const text = plain(textOf(one?.text)).trim();
    const state = STEP_STATES.find((name) => name === one?.state);
    return text === "" || state === undefined ? [] : [{ text, state }];
  });
}
