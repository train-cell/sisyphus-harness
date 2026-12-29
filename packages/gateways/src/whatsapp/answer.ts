/**
 * The answers to the commands of H15 that the kernel can give today (plan H15, function 6). Each answer is built from what the kernel says
 * at the time it is asked. A command that is not connected yet says so, in the language of the message, and does nothing.
 */
import { BRAND, type KernelClient } from "@harness/protocol";
import { GatewayError } from "../core/errors.ts";
import { COMMAND_NAMES, type Command, slashRowOf } from "./commands.ts";
import type { MemoryPort } from "./memory.ts";
import { type Language, say } from "./words.ts";

/** The number of questions that wait for a person, as the kernel lists them. */
async function waitingApprovals(kernel: KernelClient): Promise<number> {
  const { questions } = await kernel.call("trust.approval_list", {});
  return questions.length;
}

/** One model that the owner has set up, by its name `provider/model`. */
export interface OwnModel {
  readonly model_id: string;
  /** The model of a task that names none. */
  readonly isUsual: boolean;
}

/** The models that the owner has set up on the computer. Null: their file cannot be read. */
export type ModelsPort = () => Promise<readonly OwnModel[] | null>;

/** The names of the models for a reader: those of the owner's file, then the profiles of the kernel for other models. Null: the file cannot be read. */
async function modelNames(
  kernel: KernelClient,
  language: Language,
  port: ModelsPort | undefined,
): Promise<readonly string[] | null> {
  const own = port === undefined ? [] : await port();
  if (own === null) return null;
  const { items } = await kernel.call("profiles.list", {});
  const names = new Set(own.map(({ model_id }) => model_id));
  return [
    ...own.map(({ model_id, isUsual }) =>
      isUsual ? `${model_id} (${say("model_usual", language)})` : model_id,
    ),
    ...items
      .filter(({ model_id }) => !names.has(model_id))
      .map(({ model_id, status }) => `${model_id} (${status})`),
  ];
}

/** `/status`: the connections, the memory and the load of the machine, the disk, the sessions, the models and the questions that wait. */
export async function statusText(
  kernel: KernelClient,
  language: Language,
  port?: ModelsPort,
): Promise<string> {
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
  // The sessions are the kernel's own list, up to 500.
  const { sessions } = await kernel.call("ledger.session_list", { limit: 500 });
  const models = await modelNames(kernel, language, port);
  return say("status_line", language, {
    clients: String(resources.clients),
    max: String(resources.max_clients),
    memory,
    load,
    disk,
    sessions: String(sessions.length),
    models: models === null ? say("disk_unknown", language) : String(models.length),
    approvals: String(await waitingApprovals(kernel)),
  });
}

/** The last call of one model in the last 24 hours. The names are those that the owner has given to the models. */
export interface ModelCall {
  readonly model_id: string;
  /** In milliseconds since 1970. */
  readonly ended_ms: number;
  /** From the first piece of the answer to the last. Null when the call did not measure it: an answer of one piece has no speed. */
  readonly tokens_per_second: number | null;
}

/** The last call of each model. Null while they are still being read. */
export interface CallsPort {
  readonly calls: () => Promise<readonly ModelCall[] | null>;
  readonly nowMs: number;
}

/** `/models`: the models that are set up, which one works when a task names none, and how fast each was that has worked lately (plan §13, function 6). */
export async function modelsText(
  kernel: KernelClient,
  language: Language,
  port?: CallsPort,
  own?: ModelsPort,
): Promise<string> {
  const names = await modelNames(kernel, language, own);
  const line =
    names === null
      ? say("models_unreadable", language, { command: `${BRAND.command} models` })
      : names.length === 0
        ? say("no_models", language)
        : say("models_line", language, { models: names.join(", ") });
  if (port === undefined) return line;
  const calls = await port.calls();
  if (calls === null) return `${line}\n${say("models_speed_later", language)}`;
  if (calls.length === 0) return line;
  const told = calls.map((call) => callText(call, port.nowMs, language)).join(", ");
  return `${line}\n${say("models_speed", language, { calls: told })}`;
}

function callText(call: ModelCall, nowMs: number, language: Language): string {
  const { model_id, ended_ms, tokens_per_second: rate } = call;
  // Below ten a tenth counts. The number is rounded first, so that 9.96 does not become 10.0.
  const digits = rate !== null && Math.round(rate * 10) < 100 ? 1 : 0;
  const speed =
    rate === null
      ? say("speed_unknown", language)
      : say("speed", language, {
          speed: rate.toLocaleString(language, { maximumFractionDigits: digits }),
        });
  return `${model_id} ${speed} (${agoText(nowMs - ended_ms, language)})`;
}

function agoText(ms: number, language: Language): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return say("ago_now", language);
  if (minutes === 1) return say("ago_minute", language);
  if (minutes < 60) return say("ago_minutes", language, { count: String(minutes) });
  const hours = Math.floor(minutes / 60);
  return hours === 1
    ? say("ago_hour", language)
    : say("ago_hours", language, { count: String(hours) });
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

/** The answer to a slash that is no command. When only what stands behind the name is wrong, it says how the command is written and what it does. */
export function unknownText(text: string, language: Language): string {
  const row = slashRowOf(text);
  const unknown = say("unknown_command", language);
  if (row === undefined) return unknown;
  const how = language === "en" ? row.english : row.greek;
  const what = say(`help_${row.command}` as const, language);
  return `${unknown}\n${say("command_use", language, { how, what })}`;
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
  calls?: CallsPort,
  models?: ModelsPort,
): Promise<string> {
  switch (command.kind) {
    case "status":
      return statusText(kernel, language, models);
    case "models":
      return modelsText(kernel, language, calls, models);
    case "help":
      return helpText(language);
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
