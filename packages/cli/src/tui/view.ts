/**
 * What a surface knows of a conversation: the words, the calls, the checks and the receipts, in their order. It comes from the events of
 * the kernel alone, so a run that is opened again looks the same as one that was watched.
 */
import type { JsonValue } from "@harness/protocol";
import type { NearLimit } from "@harness/runtime";
import { type AskedWords, CALL_PROGRESS, type StepOfRun } from "@harness/tools";
import { oneLine, visible } from "@harness/tools/text";
import type { Language } from "../history/language.ts";
import { ASKS, ASKS_OVER, askedIn } from "../show/asked.ts";
import { leftLine, nextStep, refusalLine, takeoverLine, waitLine } from "../show/ended.ts";
import { limitText, type RunEvent, textOf } from "../show/events.ts";
import { farText } from "../show/far.ts";
import { formText } from "../show/form.ts";
import { jobLine } from "../show/job.ts";
import { duration } from "../show/look.ts";
import { lastNear, nearIn, nearText } from "../show/near.ts";
import { whyIn } from "../show/network.ts";
import { DARK, type Palette } from "../show/palette.ts";
import type { Receipt } from "../show/receipt.ts";
import { reviewLine } from "../show/reviewed.ts";
import { changedSteps, STEPS, stepLine, stepsIn } from "../show/steps.ts";
import { boardLine, helperLine } from "../show/team.ts";
import { HAS_TURN, LOADED_UNKNOWN, PUTS_OUT, TurnLines, WAITS_FOR_TURN } from "../show/turn.ts";
import type { FileChange } from "./changes.ts";
import type { Drawing } from "./picture/drawing.ts";
import type { Details } from "./settings.ts";

export type Tone = "quiet" | "good" | "bad" | "warn";

interface Base {
  readonly id: number;
  /** Another number after each change, so that nobody draws again what is the same. */
  rev: number;
}
export type Block = Base &
  (
    | {
        readonly kind: "person";
        readonly how: "goal" | "steer";
        readonly text: string;
        /** When the person wrote it, for `/details more`. */
        readonly at?: number;
        /** The pictures that go with it, where the terminal draws them. */
        pictures?: readonly Drawing[];
      }
    | { readonly kind: "text"; text: string; isOpen: boolean }
    | {
        readonly kind: "call";
        readonly tool: string;
        readonly summary: string;
        /** A script has called it, not the model itself. */
        readonly isInside: boolean;
        readonly at: number;
        /** `unknown`: nobody could say any more how it ended. */
        state: "running" | "done" | "failed" | "unknown";
        code: string | null;
        ms: number | null;
        /** What the call has shown to the model, where the terminal draws it. */
        pictures?: readonly Drawing[];
      }
    | { readonly kind: "note"; readonly tone: Tone; readonly text: string }
    | {
        readonly kind: "check";
        readonly name: string;
        readonly outcome: string;
        readonly detail: string;
        readonly isRequired: boolean;
      }
    | {
        readonly kind: "changes";
        readonly files: readonly FileChange[];
        readonly runId: string;
        /** The project folder, when the file names are links to it. Nothing when they are not. */
        readonly root?: string | null;
        /** The pictures among the files, by their path. */
        pictures?: ReadonlyMap<string, Drawing>;
      }
    | {
        readonly kind: "receipt";
        readonly receipt: Receipt;
        /** What was said about limits that came near, in the words of the person. */
        readonly near?: readonly string[];
      }
    /** What a command has said. */
    | { readonly kind: "page"; readonly title: string; readonly text: string }
    /** What a command that the person runs with `!` prints. */
    | {
        readonly kind: "output";
        text: string;
        /** So many letters before the text are not here any more. */
        cut: number;
        /** How it ended. Null while it works. */
        head: string | null;
        tone: Tone;
      }
  );
type Call = Extract<Block, { kind: "call" }>;
type Printed = Extract<Block, { kind: "output" }>;
/** A command can print without an end. So much of the end of it stays on the screen; the record has all of it. */
const MOST_PRINTED = 60_000;
type NewBlock = Block extends infer B ? (B extends Block ? Omit<B, "id" | "rev"> : never) : never;

export interface Waiting {
  readonly id: string;
  readonly text: string;
  readonly kind: "steer" | "queue";
}

export interface Spent {
  turns: number;
  tokens: number;
  cost: number;
  isCostKnown: boolean;
  /** False when a server has not said how much an answer was: the runtime guesses it then for the limits, rather too high. */
  isCounted: boolean;
}

/** An agent whose lines the person reads in the place of these, and what it is called here. */
export interface LookedInto {
  readonly name: string;
  readonly view: View;
}

export interface NewRunInView {
  readonly runId: string;
  /** Null when the words are on the screen already. */
  readonly goal: string | null;
  /** What the model can read at once, or null when nobody knows it. */
  readonly contextWindow: number | null;
  /** When it has begun, if that was before now. */
  readonly startedAt?: number;
}

/** Makes pictures ready for this terminal (`picture/gallery.ts`). A terminal that draws none has none of this. */
export interface Draws {
  /** Those that a message of a run has. */
  ofMessage(runId: string, handles: readonly string[]): Promise<readonly Drawing[]>;
  /** Those among the files of a folder that a run has made or changed. */
  ofFiles(root: string, files: readonly FileChange[]): Promise<ReadonlyMap<string, Drawing>>;
}
/** So many blocks keep their pictures. An older one has its line again, as in a terminal that draws none. */
const MOST_DRAWN = 24;

type Outcome = Receipt["checks"][number]["outcome"];
type Payload = { readonly [name: string]: JsonValue | undefined };
const nothingYet = (): Spent => ({
  turns: 0,
  tokens: 0,
  cost: 0,
  isCostKnown: true,
  isCounted: true,
});

/** What `activity` says from the request of a turn to the first word of its answer. */
export const WAITS_FOR_MODEL = "waits for the model";
const WAITS_FOR_ITS_TURN = "waits for its turn at the model";

export class View {
  readonly blocks: Block[] = [];
  onChange: () => void = () => undefined;
  /** A question of the model that is still open. */
  asks: AskedWords | null = null;
  /** Messages that no run has read yet. */
  waiting: readonly Waiting[] = [];
  spent: Spent = nothingYet();
  /** Tokens of the last request, of so many that the model can read at once. */
  context: { readonly used: number | null; readonly window: number | null } = {
    used: null,
    window: null,
  };
  runId: string | null = null;
  startedAt = 0;
  #endedAt: number | null = null;
  isWorking = false;
  #activity = "";
  /** What the last look at each check of this run has found. */
  readonly checked = new Map<string, { readonly outcome: Outcome; readonly detail: string }>();
  #calls = new Map<string, Call>();
  #lastId = 0;
  #near: readonly NearLimit[] = [];
  #turns = new TurnLines();
  /** The list of steps of this run as it stands. */
  steps: readonly StepOfRun[] = [];
  /** That another model goes on is said when it is known, and the record says it once more. */
  #notice: string | null = null;
  readonly #now: () => number;
  /** Of the person. */
  readonly language: Language;

  constructor(now: () => number = Date.now, language: Language = "en") {
    this.#now = now;
    this.language = language;
  }

  /** What the run does now, in one line. Empty when nothing works. */
  get activity(): string {
    return this.isWorking ? this.#activity : "";
  }

  begins({ runId, goal, contextWindow, startedAt }: NewRunInView): void {
    this.runId = runId;
    this.startedAt = startedAt ?? this.#now();
    this.#endedAt = null;
    this.#near = [];
    this.#turns = new TurnLines();
    this.steps = [];
    this.spent = nothingYet();
    this.context = { used: this.context.used, window: contextWindow };
    this.isWorking = true;
    this.asks = null;
    this.#activity = "begins";
    this.#calls.clear();
    this.checked.clear();
    if (goal !== null)
      this.#add({ kind: "person", how: "goal", text: visible(goal), at: this.#now() });
    this.onChange();
  }

  /** How long the run has worked. */
  elapsedMs(now: number): number {
    return Math.max(0, (this.#endedAt ?? now) - this.startedAt);
  }

  /** Why the last run of this screen has ended, in the word of the record. */
  lastReason: string | null = null;

  ends(receipt: Receipt | null): void {
    this.isWorking = false;
    this.asks = null;
    this.lastReason = receipt?.state_reason ?? null;
    this.#endedAt = receipt === null ? this.#now() : Date.parse(receipt.finished_utc);
    this.#closeText();
    for (const call of this.#calls.values()) {
      call.state = "unknown";
      call.rev += 1;
    }
    this.#calls.clear();
    if (receipt !== null) {
      this.#dropLastChecks();
      const near = this.#near.map((one) => nearText(one, this.language));
      this.#add({ kind: "receipt", receipt, near });
      const next = nextStep(receipt.state_reason, this.language);
      if (next !== null) this.#say("quiet", next);
    }
    this.onChange();
  }

  /** The agent into which the person looks now. The conversation goes on meanwhile. */
  inside: LookedInto | null = null;
  looksInto(agent: LookedInto | null): void {
    this.inside = agent;
    this.onChange();
  }

  /** How much the lines tell: see `/details`. The screen draws again when it changes. */
  details: Details = "less";
  /** The colors, or null for none: see `/theme`. */
  palette: Palette | null = DARK;
  /** The keys of vim in the line for words: see `/vim`. */
  vim = false;
  /** The person wants guesses of what comes next: see `/guess`. */
  guesses = false;
  /** The words that stand in the empty line now. They are the words of a model, so no command and no file stands in them. */
  guess: string | null = null;
  /** Whether file names are links: see `linksOn` in settings.ts. */
  links = false;
  /** Null where no picture is drawn: every line then stands as it always has. */
  draws: Draws | null = null;
  readonly #drawn: (Block & { readonly kind: "person" | "call" })[] = [];

  /** The picture comes when it is ready. The line above it is there already, and stays alone when the picture cannot be read. */
  #hangs(block: Block | undefined, { pictures, message }: Payload): void {
    if (this.draws === null || typeof pictures !== "number" || pictures < 1) return;
    if (block?.kind !== "call" && block?.kind !== "person") return;
    if (this.runId === null || !Array.isArray(message)) return;
    void this.draws.ofMessage(this.runId, message as readonly string[]).then(
      (drawn) => {
        if (drawn.length === 0) return;
        block.pictures = [...(block.pictures ?? []), ...drawn];
        block.rev += 1;
        this.#drawn.push(block);
        const oldest = this.#drawn.length > MOST_DRAWN ? this.#drawn.shift() : undefined;
        if (oldest !== undefined && !this.#drawn.includes(oldest)) {
          oldest.pictures = [];
          oldest.rev += 1;
        }
        this.onChange();
      },
      () => undefined, // intentionally ignored: the line says what became of the call, and a picture is not worth another one
    );
  }

  note(text: string, tone: Tone = "quiet"): void {
    if (text.trim() === "") return;
    this.#closeText();
    this.#add({ kind: "note", tone, text });
    this.onChange();
  }

  /** A command of the person prints. The block for it is there with the first lines, or with the end of the command. */
  printing(): { lines(more: string, cut?: number): void; ends(head: string, tone: Tone): void } {
    let block: Printed | null = null;
    const open = (): Printed => {
      this.#closeText();
      block ??= this.#add({
        kind: "output",
        text: "",
        cut: 0,
        head: null,
        tone: "quiet",
      }) as Printed;
      block.rev += 1;
      return block;
    };
    return {
      lines: (more, cut = 0) => {
        const here = open();
        here.cut += cut;
        const text = here.text + more;
        const over = text.length - MOST_PRINTED;
        // Cut at the end of a line, and a long time from now again.
        const from = over <= 0 ? 0 : text.indexOf("\n", over + MOST_PRINTED / 4) + 1;
        here.text = text.slice(from);
        here.cut += from;
        this.onChange();
      },
      ends: (head, tone) => {
        Object.assign(open(), { head, tone });
        this.onChange();
      },
    };
  }

  /** Another model goes on with the task. */
  goesOver(notice: string): void {
    this.#notice = notice;
    this.note(notice, "warn");
  }

  page(title: string, text: string): void {
    this.#addBefore({ kind: "page", title, text });
    this.onChange();
  }

  /** The changed files of this run. There is one such block, below what has happened so far. */
  changed(files: readonly FileChange[], root: string | null = null): void {
    const runId = this.runId ?? "";
    const old = this.blocks.findIndex((block) => block.kind === "changes" && block.runId === runId);
    const [before] = old >= 0 ? this.blocks.splice(old, 1) : [];
    // Only when the terminal can show links, and the file names of the run are links to its folder.
    const link = this.links ? root : null;
    if (files.length > 0) {
      const { draws } = this;
      const block = this.#addBefore({ kind: "changes", files, runId, root: link });
      if (draws !== null && root !== null && block.kind === "changes") {
        // The files are looked at every few seconds, and their pictures must not blink.
        if (before?.kind === "changes" && before.pictures !== undefined)
          block.pictures = before.pictures;
        void draws.ofFiles(root, files).then(
          (pictures) => {
            if (pictures.size === 0 && block.pictures === undefined) return;
            block.pictures = pictures;
            block.rev += 1;
            this.onChange();
          },
          () => undefined, // intentionally ignored: as above
        );
      }
    }
    this.onChange();
  }

  clear(): void {
    this.blocks.length = 0;
    this.runId = null;
    this.spent = nothingYet();
    this.context = { used: null, window: null };
    this.onChange();
  }

  /** Another message waits. */
  waits(id: string, text: string, kind: Waiting["kind"]): void {
    this.waiting = [...this.waiting.filter((one) => one.id !== id), { id, text, kind }];
    this.onChange();
  }

  /** All that wait, from the record. */
  wait(messages: readonly Waiting[]): void {
    this.waiting = messages;
    this.onChange();
  }

  waitsNoMore(id: string): void {
    this.waiting = this.waiting.filter((one) => one.id !== id);
    this.onChange();
  }

  /** What the last task here has changed. */
  get files(): readonly FileChange[] {
    const last = this.blocks.findLast((block) => block.kind === "changes");
    return last?.files ?? [];
  }

  /** What a run has used before somebody goes on with it here. What it did then is not told again. */
  hasUsed({ event_type, payload }: RunEvent): void {
    if (event_type !== "status") return;
    const { phase, turn, use } = payload as Payload;
    if (phase === "request") this.spent.turns = Number(turn);
    if (phase === "answer" || phase === "retry" || phase === "aside") this.#uses(use);
    if (phase === "answer") this.#fills(use);
  }

  show(event: RunEvent): void {
    const payload = event.payload as Payload;
    switch (event.event_type) {
      case "token_delta":
        this.#write(visible(textOf(payload.text)));
        break;
      case "tool_start":
        this.#starts(keyOf(payload), payload, false, event.ts_utc);
        break;
      case "tool_result": {
        this.#stops(keyOf(payload), payload, event.ts_utc);
        const why = oneLine(whyIn(textOf(payload.why), this.language), 500);
        if (why !== "") this.#say("warn", why);
        break;
      }
      case "status":
        this.#status(payload, event.ts_utc);
        break;
      case "approval_needed":
        this.#closeText();
        this.#activity = "waits for your answer";
        break;
      case "done":
      case "error":
        this.isWorking = false;
        this.asks = null;
        this.#closeText();
        if (textOf(payload.terminal_state) === "")
          this.#add({ kind: "note", tone: "bad", text: textOf(payload.message) || "error" });
        break;
      default:
        this.#add({ kind: "note", tone: "quiet", text: oneLine(event.event_type, 40) });
    }
    this.onChange();
  }

  #status(payload: Payload, at: string): void {
    switch (payload.phase) {
      case "started":
        this.#activity = "begins";
        break;
      case ASKS:
        this.#closeText();
        this.asks = askedIn(payload);
        this.#activity = "waits for your answer";
        break;
      case STEPS: {
        const steps = stepsIn(payload);
        if (steps === null) break;
        for (const one of changedSteps(this.steps, steps)) this.#say("quiet", stepLine(one));
        this.steps = steps;
        break;
      }
      case ASKS_OVER:
        this.asks = null;
        this.#activity = "works";
        break;
      case "resumed":
        // Whoever goes on with the run asks again if it still wants to know.
        this.asks = null;
        if (payload.drop_text === true) this.#dropText();
        this.#say("quiet", "the run goes on from its record");
        break;
      case "request":
        this.spent.turns = Number(payload.turn);
        this.#activity = WAITS_FOR_MODEL;
        break;
      case "aside_asked":
        this.#activity = "asks the model for a summary of the conversation";
        break;
      case "aside":
        this.#uses(payload.use);
        break;
      case "answer":
        this.#answered(payload);
        break;
      case "retry":
        if (payload.drop_text === true) this.#dropText();
        this.#uses(payload.use);
        if (typeof payload.until === "string") {
          this.#activity = "waits for the limit of the provider";
          this.#say("warn", waitLine(payload, this.language));
          break;
        }
        this.#say(
          "warn",
          takeoverLine(payload, this.language) ??
            leftLine(payload, this.language) ??
            `the answer did not come through (${textOf(payload.reason).replaceAll("_", " ")}), once more${
              typeof payload.wait_ms === "number" ? ` in ${duration(payload.wait_ms)}` : ""
            }`,
        );
        break;
      case "takeover":
        if (this.#notice !== payload.notice) this.#say("warn", textOf(payload.notice));
        this.#notice = null;
        break;
      case "board": {
        const line = boardLine(payload);
        if (line !== null) this.#say(line.tone, line.text);
        break;
      }
      case "helper":
      case "waits_for_helpers": {
        const line = helperLine(payload);
        if (line !== null) this.#say(line.tone, line.text);
        if (payload.phase === "waits_for_helpers") this.#activity = "waits for a helper";
        break;
      }
      case PUTS_OUT:
      case LOADED_UNKNOWN:
      case WAITS_FOR_TURN: {
        const line = this.#turns.of(payload, this.language);
        if (line !== null) this.#say("quiet", line);
        // An agent of it waits then, and what the run itself does is something else.
        if (payload.phase === WAITS_FOR_TURN && payload.below === undefined)
          this.#activity = WAITS_FOR_ITS_TURN;
        break;
      }
      case HAS_TURN:
        if (this.#activity === WAITS_FOR_ITS_TURN) this.#activity = WAITS_FOR_MODEL;
        break;
      case "review": {
        const line = reviewLine(payload);
        if (line !== null) this.#say(line.tone, line.text);
        break;
      }
      case "near_limit": {
        const near = nearIn(payload);
        if (near === null) break;
        this.#near = lastNear([...this.#near, near]);
        this.#say("warn", nearText(near, this.language));
        break;
      }
      case "no_budget":
        this.#say("bad", limitText(textOf(payload.limit)));
        break;
      case "refused":
        this.#say("bad", refusalLine(payload, this.language));
        break;
      case "input":
        this.#read(payload);
        this.#hangs(
          this.blocks.findLast(({ kind }) => kind === "person"),
          payload,
        );
        break;
      case "prompt_refused":
        // Without a message that waited it was a note of the harness.
        if (payload.delivers === undefined) break;
        this.#read(payload);
        this.#say("bad", `a hook has refused this message: ${textOf(payload.reason)}`);
        break;
      case CALL_PROGRESS: {
        const far = farText(payload, this.language);
        const key = payload.inside === undefined ? keyOf(payload) : insideKey(payload);
        const call = this.#calls.get(key)?.summary ?? textOf(payload.tool);
        // How far it is stands first: the end of a long line is cut.
        if (far !== null) this.#activity = `${far} · ${oneLine(call, 200)}`;
        break;
      }
      case "inside_call":
        this.#starts(insideKey(payload), payload, true, at);
        break;
      case "inside_result":
        this.#stops(insideKey(payload), payload, at, true);
        break;
      case "verifying":
        this.#activity = "checks";
        break;
      case "check":
        this.#closeText();
        this.checked.set(textOf(payload.check_id), {
          outcome: payload.outcome as Outcome,
          detail: oneLine(textOf(payload.detail), 2_000),
        });
        this.#add({
          kind: "check",
          name: oneLine(textOf(payload.check_id), 80),
          outcome: textOf(payload.outcome),
          detail: oneLine(textOf(payload.detail), 2_000),
          isRequired: payload.required === true,
        });
        break;
      case "job": {
        const line = jobLine(payload, this.language);
        if (line !== null) this.#say(line.tone, `· ${line.text}`);
        break;
      }
      case "answer_form":
        this.#say("warn", formText(payload, this.language));
        break;
      case "repair":
        this.#say(
          "warn",
          `a check has failed, so the model gets another try (${Number(payload.round)})`,
        );
        break;
      default:
        this.#state(textOf(payload.state));
    }
  }

  /** States in which somebody has to do something. */
  #state(state: string): void {
    if (state === "waiting_input") this.#say("warn", "the run waits for an answer");
    if (state === "paused") this.#say("warn", "the run is paused");
    if (state === "reconciling")
      this.#say("warn", "nobody knows what became of a change, so the run looks at it first");
  }

  #answered(payload: Payload): void {
    this.#closeText();
    this.#uses(payload.use);
    this.#fills(payload.use);
    if (typeof payload.refused === "string")
      this.#say("warn", `the answer was refused: ${payload.refused}`);
    this.#activity = "works";
  }

  /** How full the memory of the model is after an answer. */
  #fills(use: JsonValue | undefined): void {
    const { usage, tokens } = (use ?? {}) as { usage?: Receipt["usage"]; tokens?: number };
    // One that says nothing leaves only an estimate, and that is no fact.
    if (usage?.output_tokens == null) return;
    // Many servers of this computer do not say how much of it came from their cache. The whole is known all the same.
    const used =
      usage.input_uncached_tokens == null
        ? tokens
        : usage.input_uncached_tokens + (usage.input_cached_tokens ?? 0) + usage.output_tokens;
    if (used !== undefined && used > 0) this.context = { ...this.context, used };
  }

  #uses(use: JsonValue | undefined): void {
    const { usage, tokens, cost } = (use ?? {}) as {
      usage?: Receipt["usage"];
      tokens?: number;
      cost?: number;
    };
    this.spent.tokens += tokens ?? 0;
    this.spent.cost += cost ?? 0;
    if (tokens && (usage?.input_uncached_tokens == null || usage.output_tokens == null))
      this.spent.isCounted = false;
    if (usage?.cost_usd == null && usage?.cost_source !== "local_unpriced")
      this.spent.isCostKnown = false;
  }

  /** A waiting message has come into the conversation, or a hook has refused it. It waits no more. */
  #read(payload: Payload): void {
    const found = this.waiting.find(({ id }) => id === payload.delivers);
    if (found === undefined) return;
    this.waiting = this.waiting.filter((one) => one !== found);
    if (payload.role === "steer" || payload.phase === "prompt_refused")
      this.#add({ kind: "person", how: "steer", text: visible(found.text), at: this.#now() });
  }

  #starts(key: string, payload: Payload, isInside: boolean, at: string): void {
    this.#closeText();
    const tool = oneLine(textOf(payload.tool), 80);
    const summary = visible(textOf(payload.summary)) || tool;
    const call = this.#add({
      kind: "call",
      tool,
      summary,
      isInside,
      at: Date.parse(at),
      state: "running",
      code: null,
      ms: null,
    }) as Call;
    this.#calls.set(key, call);
    this.#activity = oneLine(summary, 200);
  }

  #stops(key: string, payload: Payload, at: string, isInside = false): void {
    let call = this.#calls.get(key);
    if (call === undefined) {
      this.#closeText();
      const tool = oneLine(textOf(payload.tool), 80);
      const known = {
        kind: "call",
        tool,
        isInside,
        state: "running",
        code: null,
        ms: null,
      } as const;
      // It was refused before it began, so nobody has said what it is.
      const summary = payload.ok === true || tool === "" ? tool || "a call" : `${tool}, not begun`;
      call = this.#add({ ...known, summary, at: Date.parse(at) }) as Call;
    }
    call.state = payload.ok === true ? "done" : "failed";
    call.code = payload.ok === true ? null : oneLine(textOf(payload.code), 40) || "failed";
    call.ms = typeof payload.ms === "number" ? payload.ms : Math.max(0, Date.parse(at) - call.at);
    call.rev += 1;
    this.#hangs(call, payload);
    this.#calls.delete(key);
    this.#activity = [...this.#calls.values()].at(-1)?.summary ?? "works";
  }

  #say(tone: Tone, text: string): void {
    this.#closeText();
    this.#add({ kind: "note", tone, text });
  }

  #write(text: string): void {
    if (text === "") return;
    const last = this.blocks.at(-1);
    if (last?.kind === "text" && last.isOpen) {
      last.text += text;
      last.rev += 1;
    } else this.#add({ kind: "text", text, isOpen: true });
    this.#activity = "writes";
  }

  #closeText(): void {
    const last = this.blocks.at(-1);
    if (last?.kind !== "text" || !last.isOpen) return;
    last.isOpen = false;
    last.rev += 1;
  }

  /** The receipt has the checks of the last round. */
  #dropLastChecks(): void {
    for (let at = this.blocks.length - 1; at >= 0; at -= 1) {
      const { kind } = this.blocks[at] as Block;
      if (kind === "check") this.blocks.splice(at, 1);
      else if (kind !== "changes") return;
    }
  }

  /** Whoever says everything again would say it twice. */
  #dropText(): void {
    const last = this.blocks.at(-1);
    if (last?.kind === "text" && last.isOpen) this.blocks.pop();
  }

  /** What does not come from the run. The next piece of an open text belongs to it, so that stays the last one and in one piece. */
  #addBefore(block: NewBlock): Block {
    const last = this.blocks.at(-1);
    const isWriting = last?.kind === "text" && last.isOpen;
    if (isWriting) this.blocks.pop();
    const added = this.#add(block);
    if (isWriting) this.blocks.push(last);
    return added;
  }

  #add(block: NewBlock): Block {
    this.#lastId += 1;
    const added = { ...block, id: this.#lastId, rev: 0 } as Block;
    this.blocks.push(added);
    return added;
  }
}

const keyOf = (payload: Payload): string => `${payload.turn}/${payload.call}`;
const insideKey = (payload: Payload): string => `${payload.parent}/${payload.inside}`;
