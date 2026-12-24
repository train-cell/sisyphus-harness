/**
 * Finds the project of a message (plan §13, function 1: "the harness finds the project (asks if unsure)"). A `#name` in the text wins when
 * it is the name of a project, then the project that the chat is bound to, then the only project there is. Every other case asks, because a
 * guess could work in the wrong project.
 */
import { type ContractTypes, type KernelClient, KernelError } from "@harness/protocol";
import { partsAround } from "./allow.ts";
import { digestOf } from "./digest.ts";
import type { InboundMessage } from "./types.ts";

export interface ProjectEntry {
  readonly project_id: string;
  readonly name: string;
}

/** The project of one chat. The number of a chat means something only at its channel and its account. */
export interface Binding {
  readonly channel: string;
  readonly account: string;
  readonly chat_id: string;
  readonly project_id: string;
}

export type Route =
  | { readonly kind: "route"; readonly project_id: string }
  | {
      readonly kind: "ask";
      readonly reason: "no_project" | "two_projects_one_name" | "unsure";
      readonly names: readonly string[];
    };

/** A tag begins a word: `a#b` and the end of a web address are none. */
const TAG = /(?<![\p{L}\p{N}\p{M}_/&#?=.-])#([\p{L}\p{N}\p{M}_-]+(?:\.[\p{L}\p{N}\p{M}_-]+)*)/gu;

/** One form for a name, however it was typed: any letter size, one form of Unicode, and a dash for each space or dot. */
const folded = (name: string): string =>
  name
    .normalize("NFC")
    .toLowerCase()
    .replaceAll("ς", "σ")
    .trim()
    .replace(/[\s.]+/gu, "-");
/** Greek capitals are written without accents, and so do many people write small letters on a phone. */
const withoutAccents = (name: string): string =>
  folded(name).normalize("NFD").replace(/\p{M}/gu, "").normalize("NFC");
/** The name as somebody can type it behind a `#`. */
const tagOf = (project: ProjectEntry): string => project.name.trim().replace(/\s+/gu, "-");

function named(tag: string, projects: readonly ProjectEntry[]): readonly ProjectEntry[] {
  const exact = projects.filter((project) => folded(project.name) === folded(tag));
  if (exact.length > 0) return exact;
  return projects.filter((project) => withoutAccents(project.name) === withoutAccents(tag));
}

/**
 * `mention` is the word that calls the assistant. A tag at the beginning of the message or right behind the mention says where to work,
 * and any other tag can be a word of the wish, as in "fix issue #12".
 */
export function routeOf(
  message: InboundMessage,
  projects: readonly ProjectEntry[],
  bindings: readonly Binding[],
  mention?: string,
): Route {
  const names = [...new Set(projects.map(tagOf))];
  const ask = (reason: "no_project" | "two_projects_one_name" | "unsure", of = names): Route => ({
    kind: "ask",
    reason,
    names: of,
  });
  const tags = partsAround(message.text ?? "", mention).flatMap((part) =>
    [...part.matchAll(TAG)].map((match, at) => ({
      // A sign or an emoji in front of it says nothing.
      isAddress: at === 0 && !/[\p{L}\p{N}]/u.test(part.slice(0, match.index)),
      found: named(match[1] ?? "", projects),
    })),
  );
  const addresses = tags.filter((tag) => tag.isAddress);
  // Whoever writes a tag there means a project. A wrong letter in it must not lead into another one.
  if (addresses.some((tag) => tag.found.length === 0)) return ask("no_project");
  const meant = addresses.length > 0 ? addresses : tags.filter((tag) => tag.found.length > 0);
  const found = [...new Set(meant.flatMap((tag) => tag.found))];
  if (found.length > 1) {
    const isOneName = meant.some((tag) => tag.found.length > 1);
    return ask(isOneName ? "two_projects_one_name" : "unsure", [...new Set(found.map(tagOf))]);
  }
  if (found[0] !== undefined) return { kind: "route", project_id: found[0].project_id };
  const binding = bindings.find(
    (one) =>
      one.channel === message.channel &&
      one.account === message.account &&
      one.chat_id === message.chat_id,
  );
  if (binding !== undefined) {
    if (projects.some((project) => project.project_id === binding.project_id))
      return { kind: "route", project_id: binding.project_id };
    return ask("no_project");
  }
  if (projects.length === 1 && projects[0] !== undefined)
    return { kind: "route", project_id: projects[0].project_id };
  return ask(projects.length === 0 ? "no_project" : "unsure");
}

/** How the sessions of a channel begin. The channel and the settings of the owner say it, never a message. */
export interface SessionKind {
  readonly surface: ContractTypes["Surface"];
  readonly mode: ContractTypes["RunMode"];
  readonly model_profile: string;
}

/**
 * The session of a chat about one project. Its ID comes from all that names it, so a new start finds the same session, and a chat that
 * turns to another project gets another session: a session keeps the project that it was made for.
 */
export async function sessionOf(
  kernel: KernelClient,
  chat: Pick<InboundMessage, "channel" | "account" | "chat_id">,
  projectId: string,
  kind: SessionKind,
): Promise<string> {
  const session_id = `gw-${digestOf(chat.channel, chat.account, chat.chat_id, projectId)}`;
  try {
    return (await kernel.call("ledger.session_get", { session_id })).session_id;
  } catch (error) {
    // intentionally ignored: the session is not there yet, and it is made below. Any other failure goes to the caller.
    if (!(error instanceof KernelError) || error.code !== "ERR_NOT_FOUND") throw error;
  }
  const made = await kernel.call("ledger.session_create", {
    session_id,
    ...kind,
    project_id: projectId,
  });
  return made.session_id;
}
