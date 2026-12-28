/**
 * A conversation as a person reads it again: what they have written, what the model has answered, the names of its calls and how each task
 * ended. The outputs of the tools stay in the record, and every word goes past the kernel first, which takes out what is a secret.
 */
import { stripVTControlCharacters } from "node:util";
import type { ContractTypes, KernelClient } from "@harness/protocol";
import { ASIDE, SessionTrees } from "@harness/runtime";
import { UsageError } from "../errors.ts";
import type { Language } from "../history/language.ts";
import { fit, type Look, localTime } from "./look.ts";
import { receiptText } from "./receipt.ts";
import { everySignInLines } from "./signs.ts";

type Run = ContractTypes["Run"];

export interface Step {
  /** `said` is what the person has written while the task worked. */
  readonly kind: "answer" | "call" | "said";
  readonly tool?: string;
  readonly text: string;
  readonly failed?: true;
}

export interface Task {
  /** Null in a fork, for what it has taken from the conversation before it. */
  readonly run_id: string | null;
  readonly at: string;
  readonly said: string;
  readonly steps: readonly Step[];
  readonly state: Run["state"] | null;
  readonly receipt: Run["receipt"] | null;
}

export interface Talk {
  readonly session_id: string;
  readonly project_id: string | null;
  readonly began_at: string;
  readonly tasks: readonly Task[];
}

const MOST_LISTED = 500;
/** Of one call: enough to know it again. */
const ABOUT = 160;
/** So much goes to the kernel at once. One line of the socket holds 4 MiB, and a sign can need six bytes there. */
const MOST_AT_ONCE = 500_000;

/** The conversation that somebody has named by the beginning of its ID, or the newest one. */
export async function sessionNamed(system: KernelClient, typed: string): Promise<string> {
  const all = await system.call("ledger.session_list", { limit: MOST_LISTED });
  const sessions = all.sessions.filter(({ session_id }) => !session_id.startsWith(ASIDE));
  if (typed === "last") {
    if (sessions[0] === undefined) throw new UsageError("there is no conversation yet");
    return sessions[0].session_id;
  }
  const like = sessions.filter(({ session_id }) => session_id.startsWith(typed));
  const [only, second] = like;
  if (only === undefined) throw new UsageError(`there is no conversation "${typed}"`);
  if (second !== undefined && only.session_id !== typed)
    throw new UsageError(
      `"${typed}" is the beginning of ${like.length} conversations. Type more of it`,
    );
  return only.session_id;
}

/**
 * The branch on which the conversation stands now. What a person has left behind is not in it. The kernel takes out the secrets that it
 * keeps, and `hide` can take out more, for a text that goes further than the screen.
 */
export async function talkOf(
  system: KernelClient,
  session_id: string,
  hide: (text: string) => string = (text) => text,
): Promise<Talk> {
  const session = await system.call("ledger.session_get", { session_id });
  const trees = new SessionTrees(system);
  const tree = await trees.read(session_id);
  const said = tree.last === null ? [] : await trees.said(tree, tree.last.entry.entry_id);
  const tasks: { run_id: string | null; at: string; said: string; steps: Open[] }[] = [];
  const calls = new Map<string, Open>();
  for (const { node, message } of said) {
    const { entry, run_id } = node;
    if (["program", "summary"].includes(entry.role)) continue;
    const task = tasks.at(-1);
    if (message.role === "user") {
      const words = wordsOf(message.content);
      if (task !== undefined && run_id !== null && task.run_id === run_id)
        task.steps.push({ kind: "said", text: words });
      else tasks.push({ run_id, at: entry.created_at, said: words, steps: [] });
    } else if (message.role === "assistant") {
      for (const part of message.content) {
        if (part.type === "text" && part.text.trim() !== "")
          task?.steps.push({ kind: "answer", text: part.text });
        if (part.type !== "toolCall") continue;
        const call: Open = { kind: "call", tool: part.name, text: aboutOf(part.arguments) };
        calls.set(part.id, call);
        task?.steps.push(call);
      }
    } else if (message.role === "toolResult" && message.isError) {
      const call = calls.get(message.toolCallId);
      if (call !== undefined) call.failed = true;
    }
  }
  const texts = tasks.flatMap((task) => [task.said, ...task.steps.map(({ text }) => text)]);
  const clean = (await cleaned(system, texts)).map(hide);
  let at = 0;
  const next = () => clean[at++] ?? "";
  const told: Task[] = [];
  for (const task of tasks) {
    const run = task.run_id === null ? null : await system.call("run.get", { run_id: task.run_id });
    told.push({
      ...{ run_id: task.run_id, at: task.at, said: next() },
      steps: task.steps.map((step) => ({ ...step, text: next() })),
      ...{ state: run?.state ?? null, receipt: run?.receipt ?? null },
    });
  }
  return {
    ...{ session_id, project_id: session.project_id ?? null, began_at: session.created_at },
    tasks: told,
  };
}

interface Open {
  kind: Step["kind"];
  tool?: string;
  text: string;
  failed?: true;
}

function wordsOf(content: string | readonly { readonly type: string; readonly text?: string }[]) {
  if (typeof content === "string") return content;
  return content.flatMap(({ type, text }) => (type === "text" ? [text ?? ""] : [])).join("\n");
}

/** What a call is about, in one line: its command or its file, or the first word that it has. */
function aboutOf(values: Readonly<Record<string, unknown>>): string {
  const texts = [values.command, values.path, ...Object.values(values)];
  const first = texts.find((value) => typeof value === "string" && value.trim() !== "");
  return fit(String(first ?? "").replace(/\s+/gu, " "), ABOUT);
}

/** Without secrets, without orders to a terminal, and with a picture for each sign that nobody would see. */
async function cleaned(system: KernelClient, texts: readonly string[]): Promise<string[]> {
  const clean: string[] = [];
  for (let from = 0; from < texts.length; ) {
    const some: string[] = [];
    let size = 0;
    for (; from < texts.length && (size === 0 || size < MOST_AT_ONCE); from += 1) {
      const text = texts[from] ?? "";
      if (some.length > 0 && size + text.length > MOST_AT_ONCE) break;
      some.push(text);
      size += text.length;
    }
    const { changed } = await system.call("trust.redact_many", { texts: some, pieces: [] });
    for (const { at, text } of changed) some[at] = text;
    clean.push(...some);
  }
  return clean.map((text) => everySignInLines(stripVTControlCharacters(text)).trim());
}

/** The words of the page, in each language: the Markdown and the web page say the same things. */
export const WORDS = {
  en: { title: "Conversation", you: "You", answer: "Answer", project: "Project", began: "Began" },
  el: { title: "Συνομιλία", you: "Εσύ", answer: "Απάντηση", project: "Έργο", began: "Άρχισε" },
} as const;

/** Markdown, so that it reads in every editor and on every page. */
export function talkText(talk: Talk, language: Language, look: Look): string {
  const words = WORDS[language];
  const project = talk.project_id === null ? [] : [`${words.project}: ${talk.project_id}`];
  const head = [
    `# ${words.title} ${talk.session_id}`,
    [...project, `${words.began}: ${localTime(talk.began_at)}`].join(" · "),
  ];
  return `${[...head, ...talk.tasks.flatMap((task) => taskText(task, words, look))].join("\n\n")}\n`;
}

function taskText(task: Task, words: (typeof WORDS)[Language], look: Look): string[] {
  const parts = [`## ${words.you} · ${localTime(task.at)}`, task.said];
  let calls: string[] = [];
  const flush = () => {
    if (calls.length > 0) parts.push(calls.join("\n"));
    calls = [];
  };
  let isAnswering = false;
  for (const step of task.steps) {
    if (step.kind === "call") {
      calls.push(
        `- ${step.failed === true ? "✗ " : ""}\`${step.tool ?? ""}\` ${step.text}`.trimEnd(),
      );
      isAnswering = false;
      continue;
    }
    flush();
    if (step.kind === "said") parts.push(`**${words.you}:** ${step.text}`);
    else parts.push(...(isAnswering ? [] : [`### ${words.answer}`]), step.text);
    isAnswering = step.kind === "answer";
  }
  flush();
  // Two spaces at the end of a line keep it a line of its own.
  if (task.receipt != null) parts.push(receiptText(task.receipt, look).split("\n").join("  \n"));
  return parts;
}

/** The last words of each task that has an answer, the newest first. */
export const answersOf = ({ tasks }: Talk): string[] =>
  tasks
    .flatMap(({ steps }) => steps.findLast(({ kind }) => kind === "answer")?.text ?? [])
    .reverse();
