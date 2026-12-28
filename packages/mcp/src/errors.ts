/** Errors of a server and of its connection, in the form of the tools. */
import {
  McpAbortError,
  McpConnectionClosedError,
  McpError,
  McpHttpError,
  McpTimeoutError,
} from "@earendil-works/pi-mcp";
import { byForm, oneLine, ToolError } from "@harness/tools";

const MAX_WORDS = 500;

/** How a request ended that got no result. */
export type Failure =
  /** The server answered, and its answer is an error. */
  | { readonly kind: "answered"; readonly text: string }
  /** The server did not take the request, so it has done nothing. */
  | { readonly kind: "refused"; readonly text: string }
  | { readonly kind: "timeout" }
  | { readonly kind: "stopped" }
  /** The connection ended, or an answer came that nobody can read. What became of the request is not known. */
  | { readonly kind: "lost"; readonly text: string };

/** No sign-in, no right, no such address or session, too large, too often. */
const REFUSED = [401, 403, 404, 405, 413, 415, 429];

export function failureOf(error: unknown): Failure {
  if (error instanceof McpTimeoutError) return { kind: "timeout" };
  if (error instanceof McpAbortError) return { kind: "stopped" };
  const text = wordsOf(error);
  if (error instanceof ToolError && error.code === "ERR_MCP_SIGN_IN")
    return { kind: "refused", text };
  if (error instanceof McpHttpError && REFUSED.includes(error.status))
    return { kind: "refused", text };
  if (error instanceof McpError) {
    // The client makes such an error itself when the answer has the wrong form or its stream broke.
    const isOwn = /^(Invalid MCP |MCP response stream failed)/.test(error.message);
    return { kind: isOwn ? "lost" : "answered", text };
  }
  if (error instanceof McpConnectionClosedError)
    return { kind: "lost", text: "the connection ended" };
  return { kind: "lost", text };
}

/**
 * The words of an error in one line. They may come from the server, so they are shown and never obeyed, and a person reads
 * them without the credentials that stand in them.
 */
export function wordsOf(error: unknown): string {
  return oneLine(byForm(error instanceof Error ? error.message : String(error)), MAX_WORDS);
}
