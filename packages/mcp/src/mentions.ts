/**
 * What a person writes to reach a server (plan M1.5): `@server:address` names a resource, and `/server:prompt key=value` starts
 * a prompt. Only names of servers that are configured count. Every other word is left exactly as it came.
 */
import type { Outcome } from "@harness/tools";
import type { McpServers } from "./servers.ts";

export interface Expanded {
  /** The message as it was written, and below it the text of each resource that was named and could be read. */
  readonly text: string;
  /** Why a named resource was not read, one line each. */
  readonly notes: readonly string[];
}

/** `@name:address`, at the start of a word. The address runs up to a space. */
const MENTION = /(?<![\p{L}\p{N}_@.-])@([A-Za-z0-9][A-Za-z0-9_-]{0,30}):(\S+)/gu;
/** Punctuation that comes after an address in a sentence, and is not part of it. */
const AFTER = /[.,;:!?)\]}>"']+$/;

/** The resources that a message names with `@server:address`, in their order and each once. Only servers that are there count. */
export interface ResourceName {
  readonly server: string;
  readonly address: string;
}

/** What a message names of the servers that are there: its resources, and the prompt that it starts when it is only that. */
export interface Names {
  readonly resources: readonly ResourceName[];
  readonly prompt: PromptCommand | null;
}

export function namesIn(text: string, names: readonly string[]): Names {
  const known = new Set(names);
  const named = new Map<string, ResourceName>();
  for (const [, server = "", raw = ""] of text.matchAll(MENTION)) {
    const address = raw.replace(AFTER, "");
    if (!known.has(server) || address === "") continue;
    named.set(`${server}:${address}`, { server, address });
  }
  return { resources: [...named.values()], prompt: parsePromptCommand(text, names) };
}

export async function expandMentions(
  text: string,
  servers: McpServers,
  signal: AbortSignal,
): Promise<Expanded> {
  const { resources } = namesIn(
    text,
    servers.status().map(({ name }) => name),
  );
  if (resources.length === 0) return { text, notes: [] };
  const blocks: string[] = [];
  const notes: string[] = [];
  for (const { server, address } of resources) {
    const read: Outcome = await servers.readResource(server, address, signal);
    if (read.ok) blocks.push(read.text);
    else notes.push(`@${server}:${address}: ${read.text}`);
  }
  return {
    text: blocks.length === 0 ? text : [text, ...blocks].join("\n\n"),
    notes,
  };
}

export interface PromptCommand {
  readonly server: string;
  readonly prompt: string;
  readonly args: { readonly [argument: string]: string };
}

const COMMAND =
  /^\/([A-Za-z0-9][A-Za-z0-9_-]{0,30}):([A-Za-z0-9][A-Za-z0-9_.-]{0,60})(?:\s+([\s\S]*))?$/;

/**
 * `/server:prompt key=value ...` when `server` is one of the names. Null for anything else, including a word that is not
 * `key=value`, so that the person's text goes on as it was written.
 */
export function parsePromptCommand(text: string, names: readonly string[]): PromptCommand | null {
  const found = COMMAND.exec(text.trim());
  if (found === null || !names.includes(found[1] ?? "")) return null;
  const args: Record<string, string> = {};
  for (const word of (found[3] ?? "").split(/\s+/).filter((one) => one !== "")) {
    const equal = word.indexOf("=");
    if (equal <= 0) return null;
    args[word.slice(0, equal)] = word.slice(equal + 1);
  }
  return { server: found[1] ?? "", prompt: found[2] ?? "", args };
}
