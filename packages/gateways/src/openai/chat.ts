/** Reads a chat request (plan H9, C "complete REST API contract"). Each error names the place in the request where the mistake is. */
import type { JsonValue } from "@harness/protocol";
import { ApiError, wrongArgument } from "./errors.ts";
import { FIXED, USED, WISHES } from "./fields.ts";
import { goalOf, type Said } from "./goal.ts";

/** The name that leaves the choice of the model to the harness. */
export const AUTOMATIC = "auto";

export interface ChatWish {
  /** The model that the request names, or null: the harness chooses, as it does for a run without `--model`. */
  readonly model: string | null;
  /** The conversation as the goal of a run. */
  readonly goal: string;
  /** Only these tools of the harness, none for an empty list, or null: all that the mode of the server allows. */
  readonly tools: readonly string[] | null;
  readonly isStream: boolean;
  /** The last piece of a stream says how many tokens were used. */
  readonly withUsage: boolean;
  /** Fields that were read and change nothing. */
  readonly unused: readonly string[];
}

type Fields = { readonly [key: string]: JsonValue };

const ROLES = ["system", "developer", "user", "assistant"] as const;
/** What clients send back with an answer of the model. All of it is empty when the answer came from here. */
const BESIDE = ["refusal", "annotations", "audio", "tool_calls", "function_call"] as const;
const MOST_MESSAGES = 2_000;

export function readChat(body: Fields): ChatWish {
  // null is how some clients say that they do not say anything.
  const given = Object.entries(body).filter(([, value]) => value !== null);
  const unused: string[] = [];
  for (const [name, value] of given) {
    if (USED.has(name)) continue;
    const wish = Object.hasOwn(WISHES, name) ? WISHES[name] : undefined;
    const rule = wish ?? (Object.hasOwn(FIXED, name) ? FIXED[name] : undefined);
    if (rule === undefined)
      throw new ApiError({
        status: 400,
        code: "unknown_parameter",
        message: `this server does not know the parameter ${shown(name)}`,
        param: shown(name),
      });
    if (!rule.fits(value)) throw wrongArgument(name, `${name} has to be ${rule.words}`);
    if (wish !== undefined) unused.push(name);
  }
  const fields = Object.fromEntries(given);
  const { messages } = fields;
  if (Array.isArray(messages) && messages.some(hasName)) unused.push("messages.name");
  const isStream = trueOrFalse(fields, "stream");
  return {
    model: modelIn(fields.model),
    goal: goalOf(messagesIn(fields.messages)),
    tools: toolsIn(fields.tools, fields.tool_choice),
    isStream,
    withUsage: usageIn(fields.stream_options, isStream),
    unused,
  };
}

/** A name of the request in one of our sentences: short, and without signs that could look like something else in a terminal. */
const shown = (name: string): string => name.replace(/[^\w.-]/g, "?").slice(0, 64);

function trueOrFalse(fields: Fields, name: string): boolean {
  const value = fields[name] ?? false;
  if (typeof value !== "boolean") throw wrongArgument(name, `${name} has to be true or false`);
  return value;
}

function modelIn(value: JsonValue | undefined): string | null {
  if (typeof value !== "string" || value === "")
    throw wrongArgument(
      "model",
      `model is missing. "${AUTOMATIC}" leaves the choice to this server`,
    );
  return value === AUTOMATIC ? null : value;
}

function usageIn(value: JsonValue | undefined, isStream: boolean): boolean {
  if (value === undefined) return false;
  if (!isStream) throw wrongArgument("stream_options", "stream_options needs stream: true");
  const options = objectAt(value, "stream_options");
  for (const [name, wish] of Object.entries(options)) {
    const param = `stream_options.${shown(name)}`;
    if (name !== "include_usage" && name !== "include_obfuscation")
      throw wrongArgument(param, "this option is not known here");
    if (typeof wish !== "boolean") throw wrongArgument(param, "it has to be true or false");
  }
  if (options.include_obfuscation === true)
    throw wrongArgument(
      "stream_options.include_obfuscation",
      "it has to be false: nobody listens between two programs on one computer",
    );
  return options.include_usage === true;
}

function objectAt(value: JsonValue | undefined, param: string): Fields {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw wrongArgument(param, `${param} has to be an object`);
  return value as Fields;
}

/** Who of several users has said it. A goal has no place for that. */
const hasName = (value: JsonValue): boolean =>
  value !== null && typeof value === "object" && !Array.isArray(value) && value.name != null;

function messagesIn(value: JsonValue | undefined): Said[] {
  if (!Array.isArray(value) || value.length === 0)
    throw wrongArgument("messages", "messages has to be a list with at least one message");
  if (value.length > MOST_MESSAGES)
    throw wrongArgument("messages", `there are more than ${MOST_MESSAGES} messages`);
  const said = value.map((one, at) => messageIn(one, `messages[${at}]`));
  if (!said.some(({ role }) => role === "user"))
    throw wrongArgument("messages", "there is no message of the user, so there is nothing to do");
  return said;
}

function messageIn(value: JsonValue, param: string): Said {
  const message = objectAt(value, param);
  const role = ROLES.find((name) => name === message.role);
  if (role === undefined)
    throw wrongArgument(
      `${param}.role`,
      `role is one of ${ROLES.join(", ")}. Tools of the caller are not used here, so there are no answers of tools`,
    );
  for (const [name, beside] of Object.entries(message)) {
    if (name === "role" || name === "content") continue;
    if (name === "name" && (beside === null || typeof beside === "string")) continue;
    const isBeside = role === "assistant" && BESIDE.some((one) => one === name);
    const says = beside !== null && !(Array.isArray(beside) && beside.length === 0);
    if (!isBeside || says)
      throw wrongArgument(
        `${param}.${shown(name)}`,
        "this server cannot use this part of a message",
      );
  }
  return { role, text: textIn(message.content, `${param}.content`) };
}

function textIn(value: JsonValue | undefined, param: string): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value) || value.length === 0)
    throw wrongArgument(param, "content has to be a text, or a list of parts with text");
  return value
    .map((one, at) => {
      const part = objectAt(one, `${param}[${at}]`);
      if (part.type !== "text")
        throw wrongArgument(`${param}[${at}].type`, "only text is read here, no pictures or sound");
      if (typeof part.text !== "string")
        throw wrongArgument(`${param}[${at}].text`, "text has to be a text");
      return part.text;
    })
    .join("\n");
}

/**
 * The tools of a request (D42). The harness has tools of its own, which the kernel watches, and it cannot call a function of the caller. So a
 * request may choose among the tools of the harness, by name alone. A tool with parameters is the description of a function of the caller,
 * also when it has the name of one of ours, and it is refused.
 */
function toolsIn(
  tools: JsonValue | undefined,
  choice: JsonValue | undefined,
): readonly string[] | null {
  if (choice !== undefined && choice !== "auto" && choice !== "none")
    throw wrongArgument("tool_choice", 'tool_choice has to be "auto" or "none"');
  if (tools !== undefined && !Array.isArray(tools))
    throw wrongArgument("tools", "tools has to be a list");
  const names = (tools ?? []).map((one, at) => {
    const param = `tools[${at}]`;
    const tool = objectAt(one, param);
    if (tool.type !== "function")
      throw wrongArgument(`${param}.type`, 'the type of a tool has to be "function"');
    const { name, ...rest } = objectAt(tool.function, `${param}.function`);
    if (typeof name !== "string" || name === "")
      throw wrongArgument(`${param}.function.name`, "a tool needs a name");
    const [more] = Object.keys(rest);
    if (more !== undefined)
      throw wrongArgument(
        `${param}.function.${shown(more)}`,
        "a function of the caller cannot be called from here. A tool of the harness is chosen by its name alone",
      );
    return name;
  });
  if (choice === "none") return [];
  return tools === undefined ? null : [...new Set(names)];
}
