/**
 * The result of a server as text and data (plan H4: "Normalize tool failures, including incomplete results"). Whatever is in
 * it is data. A part that is not text is named and not shown.
 */
import type { CallToolResult } from "@earendil-works/pi-mcp";
import type { JsonValue } from "@harness/protocol";
import { type Outcome, oneLine, problems, type Schema, visible } from "@harness/tools";

const MAX_NAME = 200;

/** The server has answered, so whatever it did is over: the effect is known, also when it reports an error. */
export function outcomeOf(result: CallToolResult, outputSchema: Schema | undefined): Outcome {
  const { content, structuredContent, isError } = result;
  const parts: string[] = [];
  for (const block of content) {
    const text = textOf(block);
    if (text === null) return broken("a part of the result has no readable form");
    parts.push(text);
  }
  const data = structuredContent as JsonValue | undefined;
  if (isError === true) {
    const text = parts.join("\n") || "The server reports an error and does not say which.";
    return { ok: false, code: "ERR_MCP_TOOL", text, effect: "done" };
  }
  if (parts.length === 0 && data === undefined) return broken("the result is empty");
  if (outputSchema !== undefined) {
    if (data === undefined) return broken("the data is missing that the server has promised");
    const wrong = problems(outputSchema, data);
    if (wrong.length > 0) return broken(`the data has another form than promised: ${wrong[0]}`);
  }
  const text = parts.length > 0 ? parts.join("\n") : JSON.stringify(data);
  return { ok: true, text, effect: "done", ...(data === undefined ? {} : { value: data }) };
}

function broken(why: string): Outcome {
  return {
    ok: false,
    code: "ERR_MCP_RESULT",
    text: `The server answered, but ${why}.`,
    effect: "done",
  };
}

/** Null when a block has not what its type needs. The client passes the blocks on as they came. */
export function textOf(given: unknown): string | null {
  const block = members(given);
  if (block === null) return null;
  const { type, text, data, mimeType, uri, name } = block;
  if (type === "text") return typeof text === "string" ? visible(text) : null;
  if (type === "image" || type === "audio") {
    if (typeof data !== "string") return null;
    return `[${type}, ${shown(mimeType)}, ${Math.floor((data.length * 3) / 4)} bytes, not shown]`;
  }
  if (type === "resource_link") {
    return typeof uri === "string" ? `[link: ${shown(name)} at ${shown(uri)}]` : null;
  }
  if (type === "resource") {
    const resource = members(block.resource);
    if (resource === null || typeof resource.uri !== "string") return null;
    if (typeof resource.text === "string") return visible(resource.text);
    if (typeof resource.blob !== "string") return null;
    const bytes = Math.floor((resource.blob.length * 3) / 4);
    return `[content of ${shown(resource.uri)}, ${shown(resource.mimeType)}, ${bytes} bytes, not shown]`;
  }
  return `[a part of the type ${shown(type)}, not shown]`;
}

export function members(value: unknown): { readonly [name: string]: unknown } | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as { readonly [name: string]: unknown })
    : null;
}

const shown = (value: unknown): string =>
  typeof value === "string" ? oneLine(value, MAX_NAME) : "unknown";
