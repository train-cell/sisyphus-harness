/**
 * What a new message does to the task that is open (plan 7.6 "Follow-ups keep scope", H4, H6). A short message, for example
 * two Greek words, goes on with the same project, branch, limits and language. A clear switch starts a new contract, and
 * what is not clear is asked. Only rules decide here, no model, and none of them can give a right: a message may take
 * the right to write away, and to give it back the host makes a new contract.
 */
import type { ContextFlags } from "../flags.ts";
import { findLiterals } from "../literals/find.ts";
import type { ContextLanguage } from "../state.ts";
import {
  AND_THE,
  CHANGE,
  FILE,
  IN_ENGLISH,
  IN_GREEK,
  NOT,
  OTHER_PROJECT,
  plain,
  READ_ONLY,
  SAME_FILE,
  SAME_PROJECT,
  SWITCH,
  WHICH,
} from "./words.ts";

export interface KnownProject {
  readonly name: string;
  readonly path: string;
}

export interface FollowUpInput {
  readonly message: string;
  /** The project that is open, or null. */
  readonly active: KnownProject | null;
  /** Every project that the message could mean. */
  readonly projects?: readonly KnownProject[];
}

export type AskReason =
  /** The message names a project that is not the open one, and does not say to go there. */
  | "other_project"
  /** Two projects have this name. */
  | "same_name"
  /** "The other project", "which of the two": the message does not say which. */
  | "unclear"
  /** Nothing is open, and the message names no project. */
  | "no_project"
  /** The message wants to go to a project that nobody knows. */
  | "unknown_project";

export type FollowUp =
  | {
      readonly action: "continue";
      readonly scope: "same_task" | "same_file" | "same_project";
      readonly project: string;
      /** The user takes the right to change anything away. */
      readonly readOnly: boolean;
      /** The user wants a change. In a contract that only reads, the host has to ask for the right first. */
      readonly wantsChange: boolean;
    }
  /** A message that stands for itself, in the open project. It gets a contract of its own. */
  | {
      readonly action: "new_task";
      readonly project: string;
      readonly readOnly: boolean;
      readonly wantsChange: boolean;
    }
  | { readonly action: "switch"; readonly project: string; readonly path: string }
  | {
      readonly action: "ask";
      readonly project: null;
      readonly reason: AskReason;
      readonly candidates: readonly KnownProject[];
    };

/** A message with more words says for itself what it wants. */
const SHORT = 8;

export function readFollowUp(input: FollowUpInput): FollowUp {
  const { active, projects = [], message } = input;
  // What stands in quotes or code is what somebody else said. It moves nobody to another project.
  const said = plain(withoutQuotes(message));
  const leaves = wished(said, SWITCH);
  const ask = (reason: AskReason, candidates: readonly KnownProject[]): FollowUp => ({
    action: "ask",
    project: null,
    reason,
    candidates,
  });

  const others = projects.filter((project) => meansOther(message, said, project, input));
  const [other, second] = others;
  if (second !== undefined) {
    const oneName = others.every(({ name }) => plain(name) === plain(second.name));
    return ask(oneName ? "same_name" : "unclear", others);
  }
  if (other !== undefined && (leaves || !SWITCH.test(said))) {
    if (leaves || active === null) {
      return { action: "switch", project: other.name, path: other.path };
    }
    return ask("other_project", [other]);
  }
  if (OTHER_PROJECT.test(said) || WHICH.test(said)) return ask("unclear", projects);
  if (active === null) return ask("no_project", projects);
  if (leaves && placeAfter(said) !== null && !holds(said, plain(active.name), PART_OF_NAME)) {
    return ask("unknown_project", projects);
  }

  const facts = {
    project: active.name,
    readOnly: READ_ONLY.test(said),
    wantsChange: wished(said, CHANGE) && !READ_ONLY.test(said),
  };
  if (said.split(" ").length > SHORT) return { action: "new_task", ...facts };
  return { action: "continue", scope: scopeOf(said, facts.wantsChange), ...facts };
}

/** `readFollowUp` behind its flag. Without it every message goes on with the open task, whatever it says. */
export function followUp(flags: ContextFlags, input: FollowUpInput): FollowUp {
  const { active, projects = [] } = input;
  if (flags.isOn("follow_up_rules")) {
    const found = readFollowUp(input);
    if (found.action !== "continue") flags.fired("follow_up_rules");
    return found;
  }
  return active === null
    ? { action: "ask", project: null, reason: "no_project", candidates: projects }
    : {
        action: "continue",
        scope: "same_task",
        project: active.name,
        readOnly: false,
        wantsChange: false,
      };
}

/** How far a short message reaches: the file at hand, a thing of the project, or simply the task. */
function scopeOf(said: string, wantsChange: boolean): "same_task" | "same_file" | "same_project" {
  if (SAME_FILE.test(said)) return "same_file";
  if (SAME_PROJECT.test(said)) return "same_project";
  if (wantsChange && FILE.test(said)) return "same_file";
  const thing = AND_THE.exec(said)?.[1];
  if (thing !== undefined) return FILE.test(said) ? "same_file" : "same_project";
  return "same_task";
}

/**
 * The language of the answers after a message. It changes only when the user says so: "ok" is no wish for English, and a
 * Greek sentence with a quote in English is no wish for a mixed text.
 */
export function languageAfter(message: string, current: ContextLanguage): ContextLanguage {
  const said = plain(withoutQuotes(message));
  const [greek, english] = [wished(said, IN_GREEK), wished(said, IN_ENGLISH)];
  if (greek === english) return current;
  return greek ? "el" : "en";
}

function withoutQuotes(message: string): string {
  let out = "";
  let from = 0;
  for (const { start, end, kind } of findLiterals(message)) {
    if (kind !== "quote" && kind !== "code") continue;
    out += `${message.slice(from, start)} `;
    from = end;
  }
  return out + message.slice(from);
}

/** The words stand there, and no "not" before them in the same part of the sentence: "όχι, μην πας", "don't fix it". */
function wished(said: string, words: RegExp): boolean {
  const at = said.search(words);
  if (at === -1) return false;
  return !NOT.test(
    said
      .slice(0, at)
      .split(/[.,;:!?]/)
      .at(-1) ?? "",
  );
}

const PART_OF_NAME = /[\p{L}\p{N}_/-]/u;

/** The message names this project, and it is not the open one. */
function meansOther(
  message: string,
  said: string,
  project: KnownProject,
  { active, projects = [] }: FollowUpInput,
): boolean {
  if (project.path === active?.path) return false;
  if (holds(message, project.path, /[\p{L}\p{N}_.-]/u)) return true;
  // Whoever says the name of the open project means the open one, also when another has the same name.
  if (active !== null && plain(project.name) === plain(active.name)) return false;
  // The path of another project may hold this name, and then the path counts.
  const bare = projects.reduce((text, { path }) => text.replaceAll(plain(path), " "), said);
  return holds(bare, plain(project.name), PART_OF_NAME);
}

/** `part` stands in `text` and does not go on on either side. */
function holds(text: string, part: string, goesOn: RegExp): boolean {
  if (part === "") return false;
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1)) {
    const [before, after] = [text[at - 1] ?? " ", text[at + part.length] ?? " "];
    if (!goesOn.test(before) && !goesOn.test(after)) return true;
  }
  return false;
}

/** The place that the message wants to go to, when it looks like the name of a project and not like "to the next step". */
function placeAfter(said: string): string | null {
  const after = said.slice(said.search(SWITCH));
  const place =
    /(?:project|εργο|repo|repository) ([\p{L}\p{N}_./-]+)|(?<![\p{L}\p{N}])([\p{L}\p{N}]+[-_/][\p{L}\p{N}_./-]+)/u;
  const found = place.exec(after);
  return found?.[1] ?? found?.[2] ?? null;
}
