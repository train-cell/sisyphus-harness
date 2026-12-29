/**
 * The answers to the commands of H15 that the kernel can give today (plan H15, function 6). Each answer is built from what the kernel says
 * at the time it is asked. A command that is not connected yet says so, in the language of the message, and does nothing.
 */
import type { KernelClient } from "@harness/protocol";
import { GatewayError } from "../core/errors.ts";
import { COMMAND_NAMES, type Command } from "./commands.ts";
import type { MemoryPort } from "./memory.ts";
import { type Language, say } from "./words.ts";

/** The number of questions that wait for a person, as the kernel lists them. */
async function waitingApprovals(kernel: KernelClient): Promise<number> {
  const { questions } = await kernel.call("trust.approval_list", {});
  return questions.length;
}

/** `/status`: the connections, the memory and the load of the machine, the disk, the sessions, the models and the questions that wait. */
export async function statusText(kernel: KernelClient, language: Language): Promise<string> {
  const resources = await kernel.call("kernel.resource_status", {});
  const { machine } = resources;
  const disk =
    resources.free_bytes === null
      ? say("disk_unknown", language)
      : `${Math.floor(resources.free_bytes / 1_000_000_000)} GB`;
  const memory =
    machine.memory_free_percent === null
      ? say("disk_unknown", language)
      : `${machine.memory_free_percent}%`;
  const load =
    machine.load_per_core === null
      ? say("disk_unknown", language)
      : machine.load_per_core.toFixed(2);
  // The sessions are the kernel's own list, up to 500; the models are the profiles that are set up.
  const { sessions } = await kernel.call("ledger.session_list", { limit: 500 });
  const { items } = await kernel.call("profiles.list", {});
  return say("status_line", language, {
    clients: String(resources.clients),
    max: String(resources.max_clients),
    memory,
    load,
    disk,
    sessions: String(sessions.length),
    models: String(items.length),
    approvals: String(await waitingApprovals(kernel)),
  });
}

/** `/models`: the model profiles that are set up, with their status. */
export async function modelsText(kernel: KernelClient, language: Language): Promise<string> {
  const { items } = await kernel.call("profiles.list", {});
  if (items.length === 0) return say("no_models", language);
  const names = items.map((item) => `${item.model_id} (${item.status})`).join(", ");
  return say("models_line", language, { models: names });
}

/** The most of a passage that a phone shows: a passage is a part of a note, and the note stays on the computer. */
const PASSAGE_CHARS = 200;

/**
 * The text with the stored secrets taken out, as the kernel takes them out. A secret is judged whole: it is taken out before any cut, so a
 * cut never leaves a part of it that the kernel no longer knows.
 */
async function cleanOf(kernel: KernelClient, text: string): Promise<string> {
  const { text: clean } = await kernel.call("trust.redact", { text });
  return clean;
}

/** `/recall`: the hits of the project's memory, with their titles and passages only. Nothing else of the search is shown. */
async function recallText(
  kernel: KernelClient,
  memory: MemoryPort,
  project: string,
  query: string,
  language: Language,
): Promise<string> {
  const hits = await memory.search(project, query);
  if (hits.length === 0) return say("memory_none", language);
  const lines: string[] = [];
  for (const hit of hits) {
    const title = await cleanOf(kernel, hit.title);
    const passage = [...(await cleanOf(kernel, hit.passage))].slice(0, PASSAGE_CHARS).join("");
    lines.push(`- ${title}: ${passage}`.trimEnd());
  }
  return say("memory_found", language, { hits: lines.join("\n") });
}

/**
 * `/remember`: the note waits for the owner's confirmation. A note that says `#noai` is not kept, and the phone is told that, with no
 * other word of the program's refusal.
 */
async function rememberText(
  kernel: KernelClient,
  memory: MemoryPort,
  project: string,
  text: string,
  language: Language,
): Promise<string> {
  // The title is cut from the text with its stored secrets taken out, so a secret across the cut is never kept in part.
  const title = [...(await cleanOf(kernel, text.trim()))].slice(0, 60).join("");
  try {
    await memory.remember(project, title, text);
  } catch (error) {
    if (error instanceof GatewayError && error.code === "ERR_NOTE_HIDDEN")
      return say("memory_refused", language);
    throw error;
  }
  return say("memory_waiting", language, { title });
}

/** The table of the commands in both names, with what each one does, for `/help` and `/βοήθεια`. */
export function helpText(language: Language): string {
  const rows = COMMAND_NAMES.map(
    (row) => `${row.english} · ${row.greek} — ${say(`help_${row.command}` as const, language)}`,
  );
  return [say("help_title", language), ...rows, say("help_other", language)].join("\n");
}

/**
 * The answer to one command. The memory commands need the memory program and the project of the chat; without them they say that the
 * command is not connected. The commands that need a run or a voice are not connected yet, and they say so.
 */
export async function answerCommand(
  kernel: KernelClient,
  language: Language,
  command: Command,
  /** Without a project of the chat, `names` are the ones that the owner can write in front. */
  memory?: {
    readonly port: MemoryPort;
    readonly project: string | undefined;
    readonly names: readonly string[];
  },
): Promise<string> {
  switch (command.kind) {
    case "status":
      return statusText(kernel, language);
    case "models":
      return modelsText(kernel, language);
    case "help":
      return helpText(language);
    case "screenshot":
      return say("screenshot_off", language);
    case "unknown_slash":
      return say("unknown_command", language);
    case "recall":
    case "remember": {
      if (memory === undefined) return say("not_built", language);
      if (memory.project === undefined) {
        if (memory.names.length === 0) return say("memory_no_project", language);
        const names = memory.names.map((name) => `#${name}`).join(", ");
        return say("memory_which_project", language, { names });
      }
      return command.kind === "recall"
        ? recallText(kernel, memory.port, memory.project, command.query, language)
        : rememberText(kernel, memory.port, memory.project, command.text, language);
    }
    default:
      return say("not_built", language);
  }
}
