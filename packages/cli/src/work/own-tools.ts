/**
 * The tools that the harness itself has for a run beyond the six (plan §7.2 "Deferred tools"): each one is there when its switch is on. They
 * share one memory program, which begins with the first question and ends with the run.
 */
import type { KernelClient } from "@harness/protocol";
import {
  type HelperDesk,
  helperTool,
  noteTool,
  OWN_TOOL_FLAGS,
  type OwnTool,
  pastTool,
  recallTool,
  type ScheduleDesk,
  scheduleTool,
  type Tool,
  type WatchSearch,
  withPrepare,
} from "@harness/tools";
import { memoryProgramOf } from "../web/memory.ts";
import { type FeatureFlag, isOn } from "./flags.ts";

export interface OwnToolsGiven {
  readonly appHome: string;
  readonly modelId: string;
  /** Whether that model works on this computer. */
  readonly isLocal: boolean;
  readonly flags: readonly FeatureFlag[];
  readonly system: Pick<KernelClient, "call">;
  /** Null for a run that is a helper itself. */
  readonly helpers: HelperDesk | null;
  /** Null for a run that may not propose a job. */
  readonly calendar: ScheduleDesk | null;
  /** Hears of each search in the notes, also of one that a script makes. */
  readonly watchSearch?: WatchSearch;
}

export class OwnTools {
  readonly tools: readonly Tool[];
  readonly #uses = new Map<string, number>();
  readonly #memory: ReturnType<typeof memoryProgramOf>;

  constructor(given: OwnToolsGiven) {
    const { appHome, modelId, isLocal, flags, system, helpers, calendar, watchSearch } = given;
    // It only begins to run with the first question.
    this.#memory = memoryProgramOf(appHome);
    const all: Readonly<Record<OwnTool, () => Tool | null>> = {
      recall: () => recallTool(this.#memory, watchSearch),
      past: () => pastTool(this.#memory),
      note: () =>
        noteTool({
          ...{ memory: this.#memory, worksHere: isLocal },
          // The kernel knows the stored secrets, and nobody here does.
          hasSecret: async (texts) =>
            (await system.call("trust.redact_many", { texts: [...texts], pieces: [] })).changed
              .length > 0,
        }),
      schedule: () => (calendar === null ? null : scheduleTool(calendar)),
      helper: () => (helpers === null ? null : helperTool(helpers)),
    };
    const names = (Object.keys(all) as OwnTool[]).filter((name) =>
      isOn(OWN_TOOL_FLAGS[name].flag_id, modelId, flags),
    );
    this.tools = names.flatMap((name) => {
      const tool = all[name]();
      return tool === null ? [] : [this.#counted(OWN_TOOL_FLAGS[name].flag_id, tool)];
    });
  }

  /** How often each switch had a part in the run. */
  uses(): Readonly<Record<string, number>> {
    return Object.fromEntries(this.#uses);
  }

  async close(): Promise<void> {
    await this.#memory?.close();
  }

  #counted(flag: string, tool: Tool): Tool {
    return withPrepare(tool, async (...given) => {
      const action = await tool.prepare(...given);
      return {
        ...action,
        run: (context) => {
          this.#uses.set(flag, (this.#uses.get(flag) ?? 0) + 1);
          return action.run(context);
        },
      };
    });
  }
}
