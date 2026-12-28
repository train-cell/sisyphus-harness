/**
 * `advice`: one short question to a stronger model in the middle of the work (plan §8.3). It sees the task, the names of the files that are changed
 * and what the model writes about where it stands. It has no tool, so its answer is words and no action. The person has chosen that model, and it
 * is paid by this run.
 */
import { ToolError } from "../errors.ts";
import { visible } from "../text.ts";
import type { Tool } from "../tool.ts";
import { HELPER_MS, type Helped, helpedText } from "./helper.ts";
import { HARNESS } from "./memory.ts";

/** So many in one run, also when it is gone on with. Whoever needs more of them needs another model. */
export const MOST_ADVICE = 3;
const MOST_QUESTION = 1_000;
const MOST_STATE = 3_000;
/** For its place in the line, its beginning and its end. */
const AROUND_MS = 60_000;

export interface AdviceWanted {
  readonly question: string;
  /** Where the work stands, in the words of the model that asks. */
  readonly state: string;
}

export interface AdviceDesk {
  /** `provider/model` of whoever answers. */
  readonly model: string;
  /** Null: the run has asked as often as it may. */
  advise(wanted: AdviceWanted, signal: AbortSignal): Promise<Helped | null>;
}

export function adviceTool(desk: AdviceDesk): Tool {
  return {
    name: "advice",
    source: HARNESS,
    toolClass: "agent",
    changes: false,
    line: "Asks a stronger model one short question about this task (advice, second opinion, συμβουλή)",
    description: `Asks a stronger model one short question while you work. It has no tools and sees only the task, the names of the files that you have changed and what you write here. Use it at a real fork: two ways that would cost much to undo, or an error that you do not understand after two tries. Not for what you can look up or try yourself. At most ${MOST_ADVICE} times in a run, and it is paid from the limits of this run.`,
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", minLength: 1, maxLength: MOST_QUESTION },
        state: {
          type: "string",
          maxLength: MOST_STATE,
          description:
            "What it has to know: what you have tried, what came out, and the lines of code that matter",
        },
      },
      required: ["question"],
      additionalProperties: false,
    },
    limits: { timeoutMs: HELPER_MS + AROUND_MS },
    asks: async () => [{ permission: "model_call", tool_class: "agent" }],
    async prepare(values) {
      const question = visible(String(values.question)).trim();
      const state = typeof values.state === "string" ? visible(values.state).trim() : "";
      if (question === "")
        throw new ToolError("ERR_TOOL_ARGUMENTS", "advice: the question is empty", "none");
      return {
        summary: `ask ${desk.model} for advice: ${question}`,
        effects: [],
        async run({ signal }) {
          const said = await desk.advise({ question, state }, signal);
          if (said === null) {
            const text = `You have asked for advice ${MOST_ADVICE} times in this run, and that is the most. Go on by your own judgement.`;
            return { ok: false, code: "ERR_ADVISED_ENOUGH", text, effect: "none" };
          }
          const text = helpedText(said);
          return said.why === null
            ? { ok: true, text, value: { answer: said.answer } }
            : { ok: false, code: "ERR_HELPER", text, effect: "none" };
        },
      };
    },
  };
}
