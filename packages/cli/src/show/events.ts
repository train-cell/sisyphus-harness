/** The events of a run as lines for a person, one after the other. The same events go out as JSON with `--jsonl`. */
import type { ContractTypes, JsonValue } from "@harness/protocol";
import type { StepOfRun } from "@harness/tools";
import { CALL_PROGRESS } from "@harness/tools";
import { oneLine, visible } from "@harness/tools/text";
import type { Output } from "../output.ts";
import { ASKS, askedIn, askedText } from "./asked.ts";
import { leftLine, refusalLine, takeoverLine, waitLine } from "./ended.ts";
import { farText } from "./far.ts";
import { formText } from "./form.ts";
import { jobLine } from "./job.ts";
import { duration, fit, hung, type Look } from "./look.ts";
import { nearIn, nearText } from "./near.ts";
import { whyIn } from "./network.ts";
import { checkLine } from "./receipt.ts";
import { reviewLine } from "./reviewed.ts";
import { exact } from "./spoken.ts";
import { changedSteps, STEPS, stepLine, stepsIn } from "./steps.ts";
import { boardLine, helperLine } from "./team.ts";
import { LOADED_UNKNOWN, PUTS_OUT, TurnLines, WAITS_FOR_TURN } from "./turn.ts";

export type RunEvent = ContractTypes["RunEvent"];
type Payload = { readonly [name: string]: JsonValue | undefined };

/** The kernel has asked, and nobody can answer in time. */
export const NOT_ALLOWED = "not allowed, because nobody is here";

/** What the result of a call says that nobody was here to allow (`run/ask.ts` of the tools). */
const NOBODY_ALLOWED: ReadonlySet<string> = new Set(["ERR_APPROVAL_DENIED", "ERR_NOBODY_TO_ASK"]);

export class EventLines {
  readonly #output: Output;
  readonly #look: Look;
  readonly #isElsewhere: boolean;
  /** Text of the model is being written, and its line has no end yet. */
  #isInText = false;
  /** So many calls have been told with their reason, because nobody is here to allow them. The result of each has only a code. */
  #told = 0;

  /**
   * `isElsewhere` is false for whoever works on the run too. Its notes say already that another model takes the task over, and that nobody
   * is here to answer a question.
   */
  constructor(output: Output, look: Look, isElsewhere = true) {
    this.#output = output;
    this.#look = look;
    this.#isElsewhere = isElsewhere;
  }

  /** The list of steps as it was shown last. */
  #steps: readonly StepOfRun[] = [];
  readonly #turns = new TurnLines();

  show(event: RunEvent): void {
    this.#output.event(event);
    if (this.#output.form !== "human") return;
    const payload = event.payload as Payload;
    if (event.event_type === "token_delta") {
      const text = visible(textOf(payload.text));
      if (text === "") return;
      this.#isInText = !text.endsWith("\n");
      this.#output.piece(text);
      return;
    }
    const line = this.lineOf(event);
    if (line === null) return;
    this.endText();
    this.#output.text(line);
  }

  /** Ends the line of the model's text, if it is open. */
  endText(): void {
    if (this.#isInText) this.#output.piece("\n");
    this.#isInText = false;
  }

  /** What a person reads of an event that is no text of the model, or null when there is nothing to say. */
  lineOf({ event_type: type, payload: said }: RunEvent): string | null {
    const payload = said as Payload;
    const { width, bad, warn, quiet } = this.#look;
    switch (type) {
      case "tool_start": {
        const call = fit(textOf(payload.summary) || textOf(payload.tool), width - 2);
        // What a command is, a screen reader reads sign by sign.
        return `· ${this.#look.speaks === true ? exact(call) : call}`;
      }
      case "tool_result": {
        if (payload.ok === true) return null;
        if (this.#told > 0 && NOBODY_ALLOWED.has(textOf(payload.code))) {
          this.#told -= 1;
          return null;
        }
        const [tool, code] = [textOf(payload.tool), textOf(payload.code) || "failed"];
        // Only when the person is the one who can change it, so it is read to its end.
        const why = oneLine(whyIn(textOf(payload.why), this.#look.language), 500);
        if (why !== "") return bad(hung(`✗ ${tool}: ${why} (${code})`, width));
        return bad(fit(`✗ ${tool}: ${code}`, width));
      }
      case "diff_preview":
        return visible(textOf(payload.text) || textOf(payload.diff)) || null;
      case "approval_needed":
        // Whole, because a person who wants to allow it the next time needs all of it.
        if (payload.nobody_here === true) {
          this.#told += 1;
          if (!this.#isElsewhere) return null;
          const by = textOf(payload.asked_by);
          const what = visible(textOf(payload.summary));
          return warn(`? ${by === "" ? "" : `${visible(by)}: `}${NOT_ALLOWED}: ${what}`);
        }
        return warn(fit(`? an approval is needed: ${textOf(payload.summary)}`, width));
      case "status":
        return this.#statusLine(payload);
      case "done":
      case "error": {
        // The receipt comes after this one, and it says how the run ended.
        if (textOf(payload.terminal_state) !== "") return null;
        return bad(fit(`✗ ${textOf(payload.message) || "error"}`, width));
      }
      default:
        return quiet(`· ${oneLine(type, 40)}`);
    }
  }

  #statusLine(payload: Payload): string | null {
    const { width, good, bad, warn, quiet } = this.#look;
    switch (payload.phase) {
      case "resumed":
        return quiet("· the run goes on");
      case "retry": {
        const rule = textOf(payload.rule);
        if (rule !== "")
          return warn(fit(`· the answer was stopped for the rule ${rule}, once more`, width));
        if (typeof payload.until === "string")
          return warn(hung(`· ${waitLine(payload, this.#look.language)}`, width));
        const next = takeoverLine(payload, this.#look.language);
        if (next !== null) return warn(hung(`· ${next}`, width));
        const left = leftLine(payload, this.#look.language);
        if (left !== null) return warn(hung(`· ${left}`, width));
        const wait = typeof payload.wait_ms === "number" ? ` in ${duration(payload.wait_ms)}` : "";
        const why = textOf(payload.reason).replaceAll("_", " ");
        return warn(fit(`· the answer did not come through (${why}), once more${wait}`, width));
      }
      case "takeover":
        return this.#isElsewhere ? warn(fit(`→ ${textOf(payload.notice)}`, width)) : null;
      case "board": {
        const line = boardLine(payload);
        if (line === null) return null;
        const paint = { quiet, good, warn }[line.tone];
        // Why something did not work out is read to its end.
        return paint(
          line.tone === "warn" ? hung(`· ${line.text}`, width) : fit(`· ${line.text}`, width),
        );
      }
      case "helper":
      case "waits_for_helpers": {
        const line = helperLine(payload);
        if (line === null) return null;
        return line.tone === "warn"
          ? warn(hung(`· ${line.text}`, width))
          : quiet(fit(`· ${line.text}`, width));
      }
      case PUTS_OUT:
      case LOADED_UNKNOWN:
      case WAITS_FOR_TURN: {
        const line = this.#turns.of(payload, this.#look.language ?? "en");
        return line && quiet(hung(`· ${line}`, width));
      }
      case "review": {
        const line = reviewLine(payload);
        if (line === null) return null;
        return { quiet, warn }[line.tone](hung(`· ${line.text}`, width));
      }
      case "job": {
        const line = jobLine(payload, this.#look.language ?? "en");
        if (line === null) return null;
        return (line.tone === "warn" ? warn : quiet)(hung(`· ${line.text}`, width));
      }
      case "answer_form":
        return warn(hung(`· ${formText(payload, this.#look.language ?? "en")}`, width));
      case "near_limit": {
        const near = nearIn(payload);
        return near && warn(hung(`! ${nearText(near, this.#look.language ?? "en")}`, width));
      }
      case STEPS: {
        const steps = stepsIn(payload);
        if (steps === null) return null;
        const lines = changedSteps(this.#steps, steps).map((one) => {
          const line = `  ${fit(stepLine(one), width - 2)}`;
          return one.state === "done" ? good(line) : quiet(line);
        });
        this.#steps = steps;
        return lines.length === 0 ? null : lines.join("\n");
      }
      case ASKS: {
        // Whoever sits at the run reads the question there.
        const asked = this.#isElsewhere ? askedIn(payload) : null;
        return asked === null ? null : warn(askedText(asked, this.#look));
      }
      case "no_budget":
        return bad(fit(`✗ ${limitText(textOf(payload.limit))}`, width));
      case "refused":
        return bad(hung(`✗ ${refusalLine(payload, this.#look.language)}`, width));
      case "answer":
        return typeof payload.refused === "string"
          ? warn(fit(`· the answer was refused: ${payload.refused}`, width))
          : null;
      case CALL_PROGRESS: {
        const far = farText(payload, this.#look.language ?? "en");
        return far && quiet(fit(`· ${oneLine(textOf(payload.tool), 80)}: ${far}`, width));
      }
      case "filter_asked": {
        const { filter, asked } = payload;
        const what = `the short output of ${textOf(filter)} was not enough, ${asked} times`;
        return quiet(fit(`· ${what}`, width));
      }
      case "check": {
        const [check_id, outcome] = [textOf(payload.check_id), textOf(payload.outcome)];
        // Nobody has looked at it and the task does not need it. The receipt says that, so here it would stand twice.
        if (outcome === "missing" && payload.required !== true) return null;
        const text = checkLine({ check_id, outcome, detail: textOf(payload.detail) }, width);
        if (outcome === "passed") return good(text);
        return (outcome === "failed" || payload.required === true ? bad : quiet)(text);
      }
      default:
        return this.#stateLine(payload);
    }
  }

  /** States in which somebody has to do something. */
  #stateLine(payload: Payload): string | null {
    const { warn } = this.#look;
    switch (payload.state) {
      case "waiting_approval":
        return warn("? the run waits for an approval");
      case "waiting_input":
        return warn("? the run waits for an answer");
      case "paused":
        return warn("‖ the run is paused");
      case "reconciling":
        return warn("! nobody knows what became of a change. The run looks at it first");
      default:
        return null;
    }
  }
}

/** The kernel names the limit. A person has to know where it stands, when the kernel has not said it already. */
export const limitText = (limit: string): string =>
  /^(?:run|child)\b/.test(limit) || limit.includes("config/limits.json")
    ? limit
    : `${limit}. What you allow stands in config/limits.json`;

export const textOf = (value: JsonValue | undefined): string =>
  typeof value === "string" ? value : "";
