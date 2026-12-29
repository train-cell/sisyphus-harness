/**
 * What a tool is (plan §7.2). A tool says what it wants to do before it does anything: the kernel is asked about that, and
 * a change is in the record before it begins. A tool never decides whether it may.
 */
import type {
  ContractTypes,
  EffectIntent,
  FileToChange,
  JsonValue,
  MethodParams,
} from "@harness/protocol";
import type {
  EffectRef,
  NamedFiles,
  TaskContract,
  ToolOutcome,
  ToolSpec,
  Values,
} from "@harness/runtime";
import type { Progress } from "./run/progress.ts";

/** What the kernel is asked: one permission and exactly what it is for. */
export type ActionRequest = MethodParams["trust.check_permission"]["request"];
export type ToolClass = ContractTypes["ToolClass"];
export type Seen = "applied" | "not_applied" | "unknown";

export interface ToolLimits {
  /** From the start of the call. A tool with a limit of its own (a command) gets more here. */
  readonly timeoutMs: number;
  /** What is kept of one result. The model reads less of it. */
  readonly maxOutputBytes: number;
  readonly maxArgumentBytes: number;
}

export const DEFAULT_LIMITS: ToolLimits = {
  timeoutMs: 120_000,
  maxOutputBytes: 1 << 20,
  maxArgumentBytes: 1 << 20,
};

export interface Outcome extends ToolOutcome {
  /** The result as data, for a script. Without it the script gets the text. */
  readonly value?: JsonValue;
}

/** A call whose arguments fit and which the kernel has not refused. */
export interface Action {
  /** One line for people. */
  readonly summary: string;
  /** Everything outside that will change, with digests where there are any. Empty for a tool that only reads. */
  readonly effects: readonly EffectIntent[];
  /** How long the command of its request may take. A yes of a person is for a command with this time and no other. */
  readonly wallMs?: number;
  /** A command that goes on after its turn, as a job. Its yes is a yes of its own, which the kernel keeps apart. */
  readonly background?: boolean;
  /** The call waits for such a job as for a command, and says how it ended, or that it goes on (`ToolOutcome.goesOn`). */
  readonly isAwaited?: boolean;
  /** What each file becomes, by the path that the kernel judged, for the question to the person. Only when one is asked. */
  readonly told?: () => ReadonlyMap<string, FileToChange>;
  /** The files of the project that its command names and can change, as far as they are there now. */
  readonly named?: (signal: AbortSignal) => Promise<NamedFiles>;
  run(context: ActContext): Promise<Outcome>;
}

export interface CallContext {
  readonly contract: TaskContract;
  /** Whether the model gets the result, or a script that goes on with it. */
  readonly reader: "model" | "script";
  readonly signal: AbortSignal;
}

export interface ActContext extends CallContext {
  /** The answer of a person to one of the requests, for the kernel. */
  readonly approvalId?: string;
  /** Hears what a command prints while it works, for somebody who looks on. The result has it too. */
  readonly says?: (text: string) => void;
  /** Hears how far a long call is. As often as it likes: only what a person can follow goes on from here. */
  readonly far?: (now: Progress) => void;
  /** Calls another tool from inside this one. It passes the same checks as a call of the model. A refusal is thrown. */
  inside(name: string, values: unknown, options: InsideOptions): Promise<Outcome>;
}

export interface InsideOptions {
  readonly reader: CallContext["reader"];
  /** Stops only this call. */
  readonly signal?: AbortSignal;
}

/** What the kernel starts itself: a command in the sandbox, in a container and on another computer. */
export const COMMANDS: readonly ActionRequest["permission"][] = [
  "process_exec",
  "container_run",
  "remote_shell",
];

export interface Tool extends ToolSpec {
  /** Who made it: `core`, or for example `mcp:github`. */
  readonly source: string;
  /** For the list of tools that are not loaded. Without it the first sentence of the description is used. */
  readonly line?: string;
  /**
   * Only `tool_search` finds it: the list of the tools that are not loaded leaves it out. So what a model reads at the beginning is the same
   * with this tool and without it.
   */
  readonly isUnlisted?: boolean;
  readonly limits?: Partial<ToolLimits>;
  /** What the call needs, before anything is read or changed. An empty list is refused, but for the two tools without rights. */
  asks(values: Values, context: CallContext): Promise<readonly ActionRequest[]>;
  /**
   * Everything that can be found out without a change. It runs only when the kernel has refused nothing. `asks` is what the
   * kernel was asked: the action is about that, and never about something that was looked up a second time.
   */
  prepare(values: Values, context: CallContext, asks: readonly ActionRequest[]): Promise<Action>;
  /** Looks whether an effect of this tool happened. It changes nothing that counts. */
  probe?(effect: EffectRef, contract: TaskContract, signal: AbortSignal): Promise<Seen>;
}

export function limitsOf(tool: Tool): ToolLimits {
  return { ...DEFAULT_LIMITS, ...tool.limits };
}
