/**
 * `sessions find WORDS` (plan M1.9): the words in the names, goals and messages of the conversations of this computer, newest first, one
 * line for each conversation. The messages are searched by the kernel, which knows the forms of a word in Greek. The names are compared
 * here, without accents and in any case. Conversations that an `/aside` has made are in no list, so they are not in the answer either.
 * Secrets are taken out of each line.
 */
import { ASIDE } from "@harness/runtime";
import { byForm } from "@harness/tools";
import { codeOf } from "../cause.ts";
import type { KernelDoor } from "../kernel.ts";
import { readNames, sameAs } from "../names.ts";

/** The most hits that the kernel gives for one question. Its best ones come first, and they are shown newest first. */
export const MOST_HITS = 50;

export interface Hit {
  readonly session_id: string;
  readonly project_id: string | null;
  /** The name of the conversation, when it has one. */
  readonly name: string | null;
  /** Who said the passage, such as `user` or `assistant`. Null when the hit is the name itself. */
  readonly role: string | null;
  readonly created_at: string;
  /** The words of the message around the hit, or the name. */
  readonly passage: string;
}

export interface Finding {
  readonly words: string;
  readonly hits: readonly Hit[];
}

interface SearchItem {
  readonly entry_id: string;
  readonly session_id: string;
  readonly project_id: string | null;
  readonly role: string;
  readonly created_at: string;
  readonly passage: string;
}

/** Lower case, without accents, and the final sigma written as the other one. */
export const foldOf = (text: string): string => sameAs(text).replaceAll("ς", "σ");

export async function findConversations(
  kernel: KernelDoor,
  words: string,
  limit: number,
): Promise<Finding> {
  const owner = await kernel.owner();
  const { items } = (await owner.call("ledger.session_search", {
    all_projects: true,
    query: words,
    limit: Math.min(limit, MOST_HITS),
  })) as { items: readonly SearchItem[] };
  const names = await readNames(kernel.appHome);
  const hits: Hit[] = [];
  const inMessages = new Set<string>();
  for (const item of items) {
    // One line for each conversation: its best place that the kernel gives first.
    if (item.session_id.startsWith(ASIDE) || inMessages.has(item.session_id)) continue;
    inMessages.add(item.session_id);
    const name = names.get(item.session_id);
    hits.push({
      session_id: item.session_id,
      project_id: item.project_id,
      name: name === undefined ? null : byForm(name),
      role: item.role,
      created_at: item.created_at,
      passage: byForm(item.passage),
    });
  }
  // A name that is found by its words, also when no message of the conversation is.
  const needed = foldOf(words)
    .split(/\s+/u)
    .filter((word) => word !== "");
  const system = await kernel.system();
  for (const [session_id, name] of names) {
    if (session_id.startsWith(ASIDE) || inMessages.has(session_id)) continue;
    if (!needed.every((word) => foldOf(name).includes(word))) continue;
    const record = await system.call("ledger.session_get", { session_id }).then(
      (found) => found,
      (error: unknown) => {
        // A name of a conversation that is gone is no hit. Any other error is the answer of the kernel, and is shown.
        if (codeOf(error) === "ERR_NOT_FOUND") return null;
        throw error;
      },
    );
    if (record === null) continue;
    hits.push({
      session_id,
      project_id: record.project_id,
      name: byForm(name),
      role: null,
      created_at: record.updated_at,
      passage: byForm(name),
    });
  }
  return { words, hits: newestFirst(hits).slice(0, limit) };
}

/** The hits by their time, the newest first. The kernel's order is by how well a hit answers, and is not this one. */
export function newestFirst<T extends { readonly created_at: string }>(hits: readonly T[]): T[] {
  return [...hits].sort((one, other) => other.created_at.localeCompare(one.created_at));
}
