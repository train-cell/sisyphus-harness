/**
 * Finds the project of a message (plan §13, function 1: "the harness finds the project (asks if unsure)"). A `#name` tag in the
 * text wins, then the project that the chat is bound to, then the only project there is. Every other case asks. Two projects of
 * one name ask as well, because a guess could work in the wrong project.
 */
import { createHash } from "node:crypto";
import type { KernelClient } from "@harness/protocol";
import type { InboundMessage } from "./types.ts";

export interface ProjectEntry {
  readonly project_id: string;
  readonly name: string;
}

export type Route =
  | { readonly kind: "route"; readonly project_id: string }
  | {
      readonly kind: "ask";
      readonly reason: "no_project" | "two_projects_one_name" | "unsure";
      readonly names: readonly string[];
    };

const TAG = /#([\p{L}\p{N}_-]+)/u;

export function routeOf(
  message: InboundMessage,
  projects: readonly ProjectEntry[],
  bound: ReadonlyMap<string, string>,
): Route {
  const names = [...new Set(projects.map((project) => project.name))];
  const tag = TAG.exec(message.text ?? "")?.[1];
  if (tag !== undefined) {
    const named = projects.filter((project) => project.name === tag);
    if (named.length === 0) return { kind: "ask", reason: "no_project", names };
    if (named.length > 1) return { kind: "ask", reason: "two_projects_one_name", names: [tag] };
    return { kind: "route", project_id: named[0]?.project_id ?? "" };
  }
  const chosen = bound.get(message.chat_id);
  if (chosen !== undefined) {
    if (projects.some((project) => project.project_id === chosen))
      return { kind: "route", project_id: chosen };
    return { kind: "ask", reason: "no_project", names };
  }
  if (projects.length === 1 && projects[0] !== undefined)
    return { kind: "route", project_id: projects[0].project_id };
  return { kind: "ask", reason: projects.length === 0 ? "no_project" : "unsure", names };
}

/**
 * The session of a chat. Its ID comes from the channel and the chat, so a restart of the kernel finds the same session again and no
 * second one is made for the same chat.
 */
export async function sessionOf(
  kernel: KernelClient,
  channel: string,
  chatId: string,
  projectId: string,
): Promise<string> {
  const session_id = `gw-${createHash("sha256").update(`${channel}\u0000${chatId}`).digest("hex").slice(0, 32)}`;
  try {
    const found = await kernel.call("ledger.session_get", { session_id });
    return found.session_id;
  } catch (error) {
    // intentionally ignored: the session is not there yet, and it is made below. Any other failure comes back from the call.
    if (!(error instanceof Error) || !/not found|NotFound|ERR_NOT_FOUND/i.test(error.message))
      throw error;
  }
  const made = await kernel.call("ledger.session_create", {
    session_id,
    surface: "studio",
    mode: "ask",
    model_profile: "replay",
    project_id: projectId,
  });
  return made.session_id;
}
