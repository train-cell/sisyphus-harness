/**
 * The tools of one run, as the runtime takes them (plan §5.1): it plans a call, asks whether it may run, runs it and looks
 * what became of a change. Everything between those steps is in `pipeline.ts`.
 */
import {
  type EffectRef,
  type GateDecision,
  type PlannedCall,
  type Steering,
  type TaskContract,
  type ToolCall,
  type ToolGate,
  type ToolHost,
  type ToolOutcome,
  type ToolPlan,
  type ToolSpec,
  type Values,
  withoutKeys,
} from "@harness/runtime";
import { type AsJob, bashTool, type ShortenOutput } from "../core/bash-tool.ts";
import { codeTool, SCRIPT_EFFECT, SCRIPT_LIMITS } from "../core/code-tool.ts";
import { editTool, formattedTool, readTool, writeTool } from "../core/file-tools.ts";
import { type CommitHands, commitsThrough } from "../core/git-commit.ts";
import { type JobWatching, jobTool } from "../core/job-tool.ts";
import { BASH, CODE, CORE, FORMATTED, READ, TOOL_SEARCH } from "../core/names.ts";
import { runStatusTool } from "../core/run-status.ts";
import type { ScriptLimits } from "../core/sandbox.ts";
import { ShownLines } from "../core/shown-lines.ts";
import { shortlist, toolSearchTool } from "../core/tool-search.ts";
import { ToolError } from "../errors.ts";
import type { DocumentReader } from "../files/document.ts";
import { type EditFormat, lineNumbers } from "../files/edit-format.ts";
import type { EditWatch } from "../files/edit-watch.ts";
import { AfterEdit, type Formatters } from "../files/formatter.ts";
import type { PictureMaker } from "../files/picture.ts";
import type { SoundReader } from "../files/sound.ts";
import type { ToolRegistry } from "../registry.ts";
import { ALL_OFF, TOOL_FLAGS, type ToolSettings } from "../settings.ts";
import { oneLine } from "../text.ts";
import type { Seen, Tool } from "../tool.ts";
import { areAlike, canHaveAlike, MOST_TOGETHER, shareFile } from "./alike.ts";
import type { Question } from "./approver.ts";
import { InsideCalls, type InsideLimits, type RunRecord, tooManyCalls } from "./inside.ts";
import { Pipeline, type PipelineOptions, type Prepared } from "./pipeline.ts";
import { progressIn } from "./progress.ts";
import { Shelf } from "./shelf.ts";

export interface RunToolsOptions extends PipelineOptions {
  /** The tools beside the six, of this run alone. */
  readonly registry: ToolRegistry;
  /** Where the calls from inside a call are written down. The store that the run itself writes to. */
  readonly record: RunRecord;
  readonly settings?: ToolSettings;
  /** How this model points at a place in a file. */
  readonly editFormat?: EditFormat;
  /** Tells the model what an edit has broken. */
  readonly watch?: EditWatch;
  /** Gives `read` the text of a document. Without it a document is a file that is no text. */
  readonly documents?: DocumentReader;
  /** Gives `read` the words in a sound file. Without it such a file is one that is no text. */
  readonly sounds?: SoundReader;
  /** Makes a picture ready for a model that sees. Without it `read` says that this model gets none. */
  readonly pictures?: PictureMaker;
  /** Makes the output of a command short by what it is. Without it the middle is cut out. */
  readonly shorten?: ShortenOutput;
  /** Makes a plain commit, which no command in the sandbox can. Without it `git commit` is a command like every other one. */
  readonly commits?: CommitHands;
  readonly insideLimits?: Partial<InsideLimits>;
  readonly scriptLimits?: Partial<ScriptLimits>;
  /** Watches a background job for words, for the lines that come to the model between its calls. Without it the job cannot be watched. */
  readonly jobWatch?: JobWatching;
  /** The command of the person that formats a kind of file after each edit of one. */
  readonly formatters?: Formatters;
  readonly formatSeconds?: number;
  /** How a command in the foreground runs: for a person who looks on. Absent: as the settings say (`longCommands`). */
  readonly commandsAsJobs?: AsJob;
}

/** The model names its calls within one answer only. */
const nameOf = ({ turn, callId }: ToolCall): string => `${turn}/${callId}`;

const INSIDE_LIMITS: InsideLimits = { calls: 200, width: 4 };
const MAX_SUMMARY = 2_000;

export class RunTools implements ToolHost, ToolGate {
  /** What the model gets with every request. It never changes during a run. */
  readonly tools: readonly ToolSpec[];
  readonly shelf: Shelf;
  readonly #contract: TaskContract;
  readonly #pipeline: Pipeline;
  readonly #record: RunRecord;
  readonly #limits: InsideLimits;
  readonly #registry: ToolRegistry;
  /** `code` and `tool_search` are not on the shelf, so nothing from inside a call can reach them. */
  readonly #callers: ReadonlyMap<string, Tool>;
  /** By the arguments of the call, which the runtime passes on as the same object. */
  readonly #waiting = new WeakMap<object, Prepared>();
  readonly #settings: ToolSettings;
  #scripts = 0;
  #wentOn = 0;
  readonly #afterEdit: AfterEdit | null;
  readonly #formatted: Tool;
  /** Null until the first request. */
  #shortlisted: readonly string[] | null = null;

  constructor(options: RunToolsOptions) {
    const { contract, kernel, registry } = options;
    const settings = options.settings ?? ALL_OFF;
    const format = options.editFormat ?? lineNumbers;
    // A run that only plans has a sandbox without a place to write, and the kernel refuses it every change.
    const changes = contract.mode !== "plan";
    // What `read` showed of each version of a file in this run: `write` replaces a file only when all of it was shown.
    const reads = new ShownLines();
    const { formatters } = options;
    this.#afterEdit =
      formatters === undefined ? null : new AfterEdit(formatters, options.formatSeconds);
    // A text of this process as the model has seen it.
    const asShown = (text: string) => withoutKeys(options.record, text);
    this.#formatted = formattedTool(format, asShown, options.watch, reads);
    const bash = bashTool(
      kernel,
      settings.outputBytes,
      options.shorten,
      options.commandsAsJobs ?? (settings.longCommands ? "may go on" : undefined),
    );
    registry.replace(CORE, [
      readTool(kernel, format, settings.outputBytes, options, reads),
      editTool(format, asShown, options.watch, options.documents !== undefined, reads),
      writeTool(asShown, options.watch, reads),
      {
        ...(options.commits === undefined ? bash : commitsThrough(bash, options.commits, kernel)),
        changes,
      },
      runStatusTool(kernel),
      jobTool(kernel, settings.outputBytes, options.jobWatch),
    ]);
    this.shelf = new Shelf(registry, contract, settings);
    const { tool_classes } = contract;
    const code = codeTool(this.shelf, changes, { ...SCRIPT_LIMITS, ...options.scriptLimits });
    const callers = [
      ...(settings.codeMode ? [code] : []),
      ...(settings.deferral ? [toolSearchTool(this.shelf, changes, settings.outputBytes)] : []),
    ].filter((tool) => tool_classes.includes(tool.toolClass));
    this.#callers = new Map(callers.map((tool) => [tool.name, tool]));
    this.tools = [...this.shelf.direct, ...callers].map(specOf);
    this.#contract = contract;
    this.#settings = settings;
    this.#registry = registry;
    this.#pipeline = new Pipeline(options);
    this.#record = options.record;
    this.#limits = { ...INSIDE_LIMITS, ...options.insideLimits };
  }

  async plan(call: ToolCall, signal: AbortSignal): Promise<ToolPlan> {
    const { name } = call.tool;
    if (!this.tools.some((tool) => tool.name === name)) {
      throw new ToolError("ERR_TOOL_HOST", `${name} is no tool of this run`, "none");
    }
    const tool = this.#callers.get(name) ?? this.shelf.find(name);
    const prepared = await this.#pipeline.prepare(tool, call.values, "model", signal, call.callId);
    this.#waiting.set(call.values, prepared);
    const { summary, effects, background, isAwaited, named } = prepared.action;
    return {
      ...{ summary: oneLine(summary, MAX_SUMMARY), effects },
      ...(background === true && isAwaited !== true ? { background } : {}),
      ...(named === undefined ? {} : { named }),
    };
  }

  async check(call: PlannedCall, signal: AbortSignal): Promise<GateDecision> {
    const prepared = this.#waiting.get(call.values);
    if (prepared === undefined) {
      return { allow: false, code: "ERR_TOOL_HOST", reason: "this call was not planned" };
    }
    return this.#pipeline.judge(prepared, signal, {
      call: nameOf(call),
      alike: (first, stop) => this.#alike(first, call.later ?? [], stop),
    });
  }

  /** What the later calls would ask that is like `first`. Where another change stands between them, they are asked about at their turn. */
  async #alike(
    first: Question,
    later: readonly ToolCall[],
    signal: AbortSignal,
  ): Promise<readonly Question[]> {
    const found: Question[] = [];
    if (!canHaveAlike(first)) return found;
    for (const call of later) {
      const { tool, values } = call;
      const isKnown = tool.name === first.tool && !this.#callers.has(tool.name);
      const question = isKnown
        ? await this.#pipeline.foresee(this.shelf.find(tool.name), values, nameOf(call), signal)
        : null;
      const isOne = question !== null && areAlike(first, question);
      if (isOne && ![first, ...found].some((one) => shareFile(one, question))) found.push(question);
      else if (tool.changes) break;
      if (found.length === MOST_TOGETHER - 1) break;
    }
    return found;
  }

  async run(call: PlannedCall, signal: AbortSignal): Promise<ToolOutcome> {
    const prepared = this.#waiting.get(call.values);
    if (prepared === undefined) {
      throw new ToolError("ERR_TOOL_HOST", "this call was not planned", "none");
    }
    this.#waiting.delete(call.values);
    if (prepared.tool.name === CODE) this.#scripts += 1;
    // An edit whose file cannot be looked at says so itself.
    const edit = await this.#afterEdit
      ?.stateBefore(prepared.tool, call.values, call.contract)
      .catch(() => null); // intentionally ignored: see above
    const inside = new InsideCalls({
      pipeline: this.#pipeline,
      record: this.#record,
      limits: this.#limits,
      find: (name) =>
        name === FORMATTED && edit != null ? this.#formatted : this.shelf.find(name),
      parent: { turn: call.turn, callId: call.callId },
      signal,
    });
    const both = AbortSignal.any([signal, inside.stopped]);
    const mayCall = this.#callers.has(prepared.tool.name);
    const acted = await this.#pipeline.act(
      prepared,
      both,
      async (name, values, options) => {
        if (!mayCall) throw new ToolError("ERR_TOOL_HOST", "this tool cannot call others", "none");
        return inside.call(name, values, options);
      },
      { far: progressIn(this.#record, { turn: call.turn, call: call.callId }, prepared.tool.name) },
    );
    const { value: _data, ...outcome } =
      edit == null || !acted.ok || this.#afterEdit === null
        ? acted
        : await this.#afterEdit.after(edit, acted, (name, values) =>
            inside.call(name, values, { reader: "script" }),
          );
    if (outcome.goesOn === true) this.#wentOn += 1;
    await inside.settled();
    const { broken, recordFailure, isFlooded } = inside;
    if (recordFailure !== null) throw recordFailure.error;
    if (broken === null && isFlooded) {
      const { code, message } = tooManyCalls(this.#limits.calls);
      return { ok: false, code, text: `${message} It was ended.`, effect: "done" };
    }
    if (broken === null) return outcome;
    const code = broken.code ?? "ERR_TOOL_FAILED";
    const text = `A change inside this call had no certain outcome, so the call ended there. ${code}: ${broken.text}`;
    return { ok: false, code, text, effect: "unknown" };
  }

  async probe(effect: EffectRef, signal: AbortSignal): Promise<Seen> {
    // A script ends with the program that ran it, and each change that it made is an effect of its own.
    const callers = [SCRIPT_EFFECT.target, TOOL_SEARCH];
    if (effect.kind === SCRIPT_EFFECT.kind && callers.includes(effect.target)) return "applied";
    for (const tool of this.#registry.all()) {
      const seen = await tool.probe?.(effect, this.#contract, signal);
      if (seen !== undefined && seen !== "unknown") return seen;
    }
    return "unknown";
  }

  /**
   * The command that the person typed with `!` (M1.9): the tool `bash` as a call of the model has it, with the same sandbox, rules, hooks and
   * questions. No model asks for it, and its outcome is what the person reads. A run with no right to `bash` refuses it, as it refuses the model.
   * `says` hears the lines that it prints while it works, when commands run as jobs here (`commandsAsJobs`).
   */
  async ofPerson(
    values: Values,
    signal: AbortSignal,
    says?: (lines: string) => void,
  ): Promise<ToolOutcome> {
    try {
      const prepared = await this.#pipeline.prepare(this.shelf.find(BASH), values, "model", signal);
      const decision = await this.#pipeline.judge(prepared, signal);
      if (!decision.allow) return { ok: false, code: decision.code, text: decision.reason };
      const alone = async () => {
        throw new ToolError("ERR_TOOL_HOST", "this tool cannot call others", "none");
      };
      const { value: _data, ...outcome } = await this.#pipeline.act(
        prepared,
        signal,
        alone,
        says === undefined ? {} : { says },
      );
      return outcome;
    } catch (error) {
      // A refusal before the command began has done nothing. The person reads it on the screen, as the model reads its own.
      if (!(error instanceof ToolError)) throw error;
      return { ok: false, code: error.code, text: error.message, effect: "none" };
    }
  }

  /**
   * What `read` shows of a file, for words that the program itself says to the model. It goes the way of every call, with the rules, the hooks
   * and the question to a person, and stands in the record with those words and not as a call.
   */
  async shows(values: Values, signal: AbortSignal): Promise<ToolOutcome> {
    try {
      const prepared = await this.#pipeline.prepare(this.shelf.find(READ), values, "model", signal);
      const said = await this.#pipeline.judge(prepared, signal);
      if (!said.allow) return { ok: false, code: said.code, text: said.reason };
      const { value: _data, ...outcome } = await this.#pipeline.act(prepared, signal, async () => {
        throw new ToolError("ERR_TOOL_HOST", "this tool cannot call others", "none");
      });
      return outcome;
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      return { ok: false, code: error.code, text: error.message };
    }
  }

  /** Whether `read` would show this file without a question to anybody, for words of the program that have a part of it from elsewhere. */
  async mayShow(path: string, signal: AbortSignal): Promise<boolean> {
    return this.#pipeline.isOpen(this.shelf.find(READ), { path }, signal);
  }

  /** The words of the user, and before them what changed on the shelf and which tools fit the task. */
  steering(user?: Steering): Steering {
    return async () => [...this.shelf.notices(), ...this.#listed(), ...((await user?.()) ?? [])];
  }

  /** The tools that the model was given because their words fit the task. */
  get shortlisted(): readonly string[] {
    return this.#shortlisted ?? [];
  }

  /** How often each flag of the tools has changed the run. */
  uses(): Readonly<Record<string, number>> {
    const { code_mode, deferral, long_commands, shortlist } = TOOL_FLAGS;
    const times = [
      [code_mode.flag_id, this.#scripts],
      // The list of the prompt was made once. It is another one only when something is left out of it.
      [deferral.flag_id, this.#settings.deferral && this.shelf.deferred().length > 0 ? 1 : 0],
      [shortlist.flag_id, this.shortlisted.length > 0 ? 1 : 0],
      [long_commands.flag_id, this.#wentOn],
    ] as const;
    return Object.fromEntries(times.filter(([, count]) => count > 0));
  }

  /** Said once, before the first request. It stands in the conversation, so the prefix stays what it was. */
  #listed(): readonly string[] {
    const { shortlist: isOn, outputBytes } = this.#settings;
    // Without deferral no tool is left to find: the model was shown all of them.
    if (!isOn || this.#shortlisted !== null) return [];
    const found = shortlist(this.shelf, this.#contract.goal, outputBytes);
    this.#shortlisted = found?.names ?? [];
    return found === null ? [] : [found.text];
  }

  close(): void {
    this.shelf.close();
  }
}

/** What the runtime knows of a tool. It looks at the arguments first, so what a tool says about wrong ones has to be with it. */
function specOf({ name, description, parameters, toolClass, changes, ...more }: Tool): ToolSpec {
  const { explains, takes } = more;
  return {
    ...{ name, description, parameters, toolClass, changes },
    ...(explains === undefined ? {} : { explains }),
    ...(takes === undefined ? {} : { takes }),
  };
}
