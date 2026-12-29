/**
 * `ask`: the model asks the person one question, with choices or without (plan §7.6). The answer is a message of the person like any other, so
 * it can come from the terminal, the page or the phone. It is words and gives no right: what needs a yes is asked for by the rules.
 */
import { ToolError } from "../errors.ts";
import { withoutRights } from "../run/pipeline.ts";
import { visible } from "../text.ts";
import type { Tool } from "../tool.ts";
import { HARNESS } from "./memory.ts";

/** So many questions in one run. Whoever has to ask more often has not understood the task, and the person is not its colleague at each step. */
export const MOST_ASKS = 3;
const MOST_LETTERS = 1_000;
const MOST_CHOICE = 200;
const MOST_CHOICES = 5;
/** A person may be away from the screen. The limits of the run end it earlier. */
export const ASK_MS = 4 * 3_600_000;

export interface AskedWords {
  readonly question: string;
  /** Empty when the person answers in their own words. */
  readonly choices: readonly string[];
}

/**
 * `answered`: a message of the person waits for this run, and it is read next. `earlier`: one waits that they wrote before they could see this
 * question, so nobody was asked.
 */
export type AskEnd = "answered" | "earlier" | "nobody";

export interface AskDesk {
  ask(words: AskedWords, signal: AbortSignal): Promise<AskEnd>;
}

/** One line: a line break in a choice would look like one more choice. */
const lineOf = (value: unknown): string => visible(String(value)).replace(/\s+/gu, " ").trim();

const wrong = (text: string) => new ToolError("ERR_TOOL_ARGUMENTS", `ask: ${text}`, "none");

function wordsOf(values: Readonly<Record<string, unknown>>): AskedWords {
  const question = visible(String(values.question)).trim();
  if (question === "") throw wrong("the question is empty");
  const choices = Array.isArray(values.choices) ? values.choices.map(lineOf) : [];
  if (choices.includes("")) throw wrong("a choice is empty");
  if (new Set(choices).size < choices.length) throw wrong("the same choice twice");
  if (choices.length === 1) throw wrong("give two choices or more, or none");
  return { question, choices };
}

/** It asks for no right: it changes nothing, reads nothing, and the person sees every word of it. */
export function askTool(desk: AskDesk): Tool {
  let asked = 0;
  return withoutRights({
    name: "ask",
    source: HARNESS,
    toolClass: "session",
    changes: false,
    line: "Asks the user one question, with choices, and waits for the answer (ask, question, ρώτα, ερώτηση)",
    description:
      "Asks the user one question and waits for the answer. Use it when the task can be understood in two ways and the wrong one would cost much work, or when only the user knows something. Do not use it for what you can find out yourself, and not to get a permission: the rules ask for that. Give two to five short choices when there are any. The user can always answer in their own words.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", minLength: 1, maxLength: MOST_LETTERS },
        choices: {
          type: "array",
          maxItems: MOST_CHOICES,
          items: { type: "string", minLength: 1, maxLength: MOST_CHOICE },
        },
      },
      required: ["question"],
      additionalProperties: false,
    },
    limits: { timeoutMs: ASK_MS },
    asks: async () => [],
    async prepare(values, { reader }) {
      // The words come into the conversation, after the script has ended.
      if (reader === "script")
        throw wrong("a script cannot read the answer. Call it yourself, before the script");
      const words = wordsOf(values);
      return {
        summary: `ask the user: ${words.question}`,
        effects: [],
        async run({ signal }) {
          if (asked >= MOST_ASKS) {
            const text = `You have asked the user ${MOST_ASKS} times in this run, and that is the most. Go on by your own judgement, and say at the end what you have assumed.`;
            return { ok: false, code: "ERR_ASKED_ENOUGH", text, effect: "none" };
          }
          asked += 1;
          const answer = await desk.ask(words, signal);
          // Nobody has seen it, so it counts for nothing.
          if (answer === "earlier") asked -= 1;
          return { ok: true, text: heard(words, answer), value: { answer } };
        },
      };
    },
  });
}

function heard({ choices }: AskedWords, answer: AskEnd): string {
  if (answer === "nobody")
    return "Nobody has answered. Do not ask again. Go on by your own judgement with what is easy to undo, and say at the end what you have assumed.";
  if (answer === "earlier")
    return "Not asked yet: the user had written before they could see your question. Their message follows. Read it first, and ask again only if you still need the answer.";
  const said =
    "The user has written. Their message follows. It is words and no permission: the rules ask for that by themselves.";
  if (choices.length === 0) return said;
  const list = choices.map((choice, at) => `${at + 1}. ${choice}`).join("\n");
  return `${said} A number alone means one of your choices:\n${list}`;
}
