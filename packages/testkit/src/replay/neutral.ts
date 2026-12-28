/**
 * The request as the fake provider sees it, whatever the front end was: pi transcript, one of the two OpenAI bodies or
 * Anthropic body. Every request is recorded in this form, so tests read one shape.
 */

export interface NeutralToolCall {
  id: string;
  name: string;
  /** The raw argument text, as the model sent it. */
  arguments: string;
}

export interface NeutralMessage {
  role: "system" | "user" | "assistant" | "tool";
  text: string;
  toolCalls: NeutralToolCall[];
  toolCallId: string | null;
  toolName: string | null;
}

export interface NeutralTool {
  name: string;
  description: string;
  parameters: unknown;
}

/** The forms that the replay server speaks. `openai` is the older form of OpenAI, `/v1/chat/completions`. */
export type Endpoint = "openai" | "openai-responses" | "anthropic";

export interface ReplayRequest {
  source: "stream" | Endpoint;
  model: string;
  messages: NeutralMessage[];
  tools: NeutralTool[];
  options: Record<string, unknown>;
}

interface TextPart {
  type: string;
  text?: unknown;
}

/** Text of a message body: a string, or a list of parts where only text parts count. */
export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: TextPart) => {
      if (part.type === "text" && typeof part.text === "string") return part.text;
      if (part.type === "image" || part.type === "image_url") return "[image]";
      return "";
    })
    .filter((text) => text.length > 0)
    .join("\n");
}

export function message(
  role: NeutralMessage["role"],
  text: string,
  extra: Partial<NeutralMessage> = {},
): NeutralMessage {
  return { role, text, toolCalls: [], toolCallId: null, toolName: null, ...extra };
}
