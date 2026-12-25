/** A small project, a scripted model that keeps to what its system prompt says, and rooms for replays of it. */
import { createHash } from "node:crypto";
import { getCurrentSystemPrompt } from "@earendil-works/pi-ai/utils/transcript";
import type { Round } from "../../src/learning/history.ts";
import { type IsOfPerson, recordedIn, roundsOf } from "../../src/learning/record.ts";
import type { ReplayPlace, Room } from "../../src/learning/trial.ts";
import type {
  TaskContract,
  ToolCall,
  ToolOutcome,
  ToolPlan,
  ToolSpec,
} from "../../src/loop/ports.ts";
import type { ModelRequest, ProviderAdapter } from "../../src/providers/types.ts";
import {
  allowAll,
  contractOf,
  EDIT,
  passes,
  type Ran,
  READ,
  run,
  TestClock,
  World,
} from "../support/made-up.ts";
import { args, call, calls, replay, says, text } from "../support/replay.ts";

const BASH: ToolSpec = {
  name: "bash",
  description: "Runs a command",
  parameters: {
    type: "object",
    properties: { command: { type: "string" } },
    required: ["command"],
    additionalProperties: false,
  },
  toolClass: "shell",
  changes: true,
};

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

/** Files and commands in memory. A command works unless `broken` has the beginning of it. */
export class Shop extends World {
  override readonly tools: readonly ToolSpec[] = [READ, EDIT, BASH];
  readonly broken: readonly string[];

  constructor(broken: readonly string[] = []) {
    super();
    this.broken = broken;
  }

  override async plan(given: ToolCall): Promise<ToolPlan> {
    if (given.tool.name === "bash") return { summary: String(given.values.command), effects: [] };
    if (given.tool.name === "read") return super.plan(given);
    const target = String(given.values.path);
    const before = this.files.get(target);
    const after_sha256 = digest(String(given.values.text));
    const known = before === undefined ? {} : { before_sha256: digest(before) };
    return { summary: target, effects: [{ kind: "file_write", target, after_sha256, ...known }] };
  }

  override act(given: Parameters<World["act"]>[0]): ToolOutcome {
    if (given.tool.name !== "bash") return super.act(given);
    const command = String(given.values.command);
    const fails = this.broken.some((begin) => command.startsWith(begin));
    return fails
      ? { ok: false, code: "ERR_COMMAND", text: `${command}: failed` }
      : { ok: true, text: "ok" };
  }
}

export const CONTRACT: Partial<TaskContract> = {
  tool_classes: ["read", "edit", "test", "shell"],
};

let ids = 0;
const nextId = () => `call-${++ids}`;
export const bash = (command: string) => calls(call(nextId(), "bash"), args({ command }));
export const edit = (path: string, content: string) =>
  calls(call(nextId(), "edit"), args({ path, text: content }));
export const answers = (words: string) => says(text(words));

/** Does a task once, as the harness does it for a person. */
export async function work(
  goal: string,
  turns: unknown[],
  more: { readonly shop?: Shop; readonly contract?: Partial<TaskContract> } = {},
): Promise<Ran> {
  const { adapter } = await replay("openai", turns);
  const contract = { ...CONTRACT, goal, ...more.contract };
  return run(adapter, { contract, world: more.shop ?? new Shop() });
}

export async function roundOfWork(
  goal: string,
  turns: unknown[],
  more: Parameters<typeof work>[2] = {},
): Promise<Round> {
  const ran = await work(goal, turns, more);
  return (await roundsOf(recordedIn(ran.store)))[0] as Round;
}

export const roundsOfRun = (ran: Ran, earlier: string | null = null, isOfPerson?: IsOfPerson) =>
  roundsOf(recordedIn(ran.store), earlier, isOfPerson);

/** What the scripted model does: with every one of these words in its system prompt, and otherwise. */
export interface Habit {
  readonly knows: readonly string[];
  readonly taught: () => unknown[];
  readonly otherwise: () => unknown[];
  readonly broken?: readonly string[];
  /** The world of each room, when it is no plain shop. */
  readonly shop?: () => Shop;
}

export interface Replays extends ReplayPlace {
  /** The system prompts of the replays, in order. */
  readonly prompts: string[];
  /** Rooms that are open now. */
  open: ReplayPlace["open"];
  left(): number;
}

export const BASE_PROMPT = "Είσαι βοηθός. Answer in the language of the user.";
export const COPY = "/Users/example/copy";

/** Rooms with a scripted model that keeps to a rule when its system prompt has it. */
export function rooms(habit: Habit, root = COPY): Replays {
  const prompts: string[] = [];
  let left = 0;
  return {
    root: contractOf().project.root,
    prompts,
    left: () => left,
    async open(): Promise<Room> {
      left += 1;
      const [knowing, other] = await Promise.all([
        replay("openai", habit.taught()),
        replay("openai", habit.otherwise()),
      ]);
      const pick = (request: ModelRequest) => {
        const prompt = getCurrentSystemPrompt(request.context.messages);
        if (prompts.at(-1) !== prompt) prompts.push(prompt);
        return habit.knows.every((words) => prompt.includes(words)) ? knowing : other;
      };
      const provider: ProviderAdapter = {
        ...describe(knowing.adapter),
        stream: (request) => pick(request).adapter.stream(request),
      };
      const { run_id: _run, session_id: _session, goal: _goal, ...contract } = contractOf(CONTRACT);
      return {
        contract: { ...contract, project: { ...contract.project, root } },
        deps: {
          provider,
          modelId: "replay-model",
          systemPrompt: BASE_PROMPT,
          host: habit.shop?.() ?? new Shop(habit.broken),
          gate: allowAll,
          checks: passes,
          clock: new TestClock(),
          random: () => 0.5,
          projectExists: async () => true,
        },
        close: async () => {
          left -= 1;
        },
      };
    },
  };
}

function describe(adapter: ProviderAdapter): Omit<ProviderAdapter, "stream"> {
  return {
    id: adapter.id,
    dialects: adapter.dialects,
    local: adapter.local,
    toolCallSignal: adapter.toolCallSignal,
    usageDialect: adapter.usageDialect,
    model: (id) => adapter.model(id),
    listModels: (signal) => adapter.listModels(signal),
  };
}
