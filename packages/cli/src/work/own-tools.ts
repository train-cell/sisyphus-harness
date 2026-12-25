/**
 * The tools that the harness itself has for a run beyond the six (plan §7.2 "Deferred tools"): each one is there when its switch is on. They
 * share one memory program, which begins with the first question and ends with the run.
 */
import { OWN_TOOL_FLAGS, type OwnTool, pastTool, recallTool, type Tool } from "@harness/tools";
import { memoryProgramOf } from "../web/memory.ts";
import { type FeatureFlag, isOn } from "./flags.ts";

export interface OwnToolsGiven {
  readonly appHome: string;
  readonly modelId: string;
  readonly flags: readonly FeatureFlag[];
}

export class OwnTools {
  readonly tools: readonly Tool[];
  readonly #uses = new Map<string, number>();
  readonly #memory: ReturnType<typeof memoryProgramOf>;

  constructor({ appHome, modelId, flags }: OwnToolsGiven) {
    // It only begins to run with the first question.
    this.#memory = memoryProgramOf(appHome);
    const all: Readonly<Record<OwnTool, () => Tool>> = {
      recall: () => recallTool(this.#memory),
      past: () => pastTool(this.#memory),
    };
    const names = (Object.keys(all) as OwnTool[]).filter((name) =>
      isOn(OWN_TOOL_FLAGS[name].flag_id, modelId, flags),
    );
    this.tools = names.map((name) => this.#counted(OWN_TOOL_FLAGS[name].flag_id, all[name]()));
  }

  /** How often each switch had a part in the run. */
  uses(): Readonly<Record<string, number>> {
    return Object.fromEntries(this.#uses);
  }

  async close(): Promise<void> {
    await this.#memory?.close();
  }

  #counted(flag: string, tool: Tool): Tool {
    return {
      ...tool,
      prepare: async (...given) => {
        const action = await tool.prepare(...given);
        return {
          ...action,
          run: (context) => {
            this.#uses.set(flag, (this.#uses.get(flag) ?? 0) + 1);
            return action.run(context);
          },
        };
      },
    };
  }
}
