/**
 * The check of a chat completion request (plan H9, C "complete REST API contract"). Only the fields listed here are accepted, so a
 * field we do not know is refused rather than ignored. The run itself is not wired yet (see GATEWAYS.md), so a valid request is
 * answered 501 after it has been checked.
 */
import type { JsonValue } from "@harness/protocol";
import { GatewayError } from "../core/errors.ts";

const FIELDS = new Set([
  "model",
  "messages",
  "stream",
  "stream_options",
  "temperature",
  "top_p",
  "max_tokens",
  "max_completion_tokens",
  "tools",
  "tool_choice",
  "user",
  "stop",
  "n",
  "seed",
  "presence_penalty",
  "frequency_penalty",
]);
const ROLES = new Set(["system", "developer", "user", "assistant", "tool"]);

export function checkChatRequest(value: JsonValue): void {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new GatewayError("ERR_BODY", "the body has to be a JSON object");
  for (const key of Object.keys(value)) {
    if (!FIELDS.has(key))
      throw new GatewayError(
        "ERR_ARGUMENT",
        `Unrecognized request argument supplied: ${key.slice(0, 64)}`,
      );
  }
  const fields = value as Record<string, JsonValue | undefined>;
  if (typeof fields.model !== "string" || fields.model === "")
    throw new GatewayError("ERR_ARGUMENT", "model is required and is a name");
  if (!Array.isArray(fields.messages) || fields.messages.length === 0)
    throw new GatewayError(
      "ERR_ARGUMENT",
      "messages is required and is a list with at least one message",
    );
  for (const message of fields.messages) {
    if (message === null || typeof message !== "object" || Array.isArray(message))
      throw new GatewayError("ERR_ARGUMENT", "each message is an object");
    const role = (message as Record<string, JsonValue | undefined>).role;
    if (typeof role !== "string" || !ROLES.has(role))
      throw new GatewayError("ERR_ARGUMENT", "a message has a role that is not known");
  }
  if (fields.stream !== undefined && typeof fields.stream !== "boolean")
    throw new GatewayError("ERR_ARGUMENT", "stream is true or false");
  if (fields.n !== undefined && fields.n !== 1)
    throw new GatewayError("ERR_ARGUMENT", "only one choice is made; n has to be 1");
  if (fields.tools !== undefined && !Array.isArray(fields.tools))
    throw new GatewayError("ERR_ARGUMENT", "tools is a list");
}
