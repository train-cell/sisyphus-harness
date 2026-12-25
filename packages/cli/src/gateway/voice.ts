/**
 * The voice of the WhatsApp channel (plan §13, function 2): the speech program that hears a note, and the owner's switches for it. The
 * program is `python -m harness_voice` of this installation, unless `APP_VOICE_PROGRAM` names another one: a JSON object with `command` (a list
 * of words) and an optional `env` (the words of its environment, which is otherwise empty). The switches are the kernel's own rows.
 */
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { VOICE_FLAGS, VoiceFlags } from "@harness/gateways";
import { type ContractTypes, type KernelClient, KernelError } from "@harness/protocol";
import { NotAvailable } from "../errors.ts";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../../../..");
const PYTHON = join(ROOT, ".venv/bin/python");

export interface SpeechSetting {
  readonly command: readonly [string, ...string[]];
  readonly env: Readonly<Record<string, string>>;
}

/** The speech program of the owner: the setting from `APP_VOICE_PROGRAM`, or this installation's own program. Read at each start. */
export function speechSettingOf(
  env: Readonly<Record<string, string | undefined>>,
  appHome: string,
): SpeechSetting {
  const given = env.APP_VOICE_PROGRAM;
  if (given === undefined || given === "")
    return {
      command: [PYTHON, "-m", "harness_voice", "--app-home", appHome],
      env: { PYTHONPATH: join(ROOT, "python") },
    };
  let parsed: unknown;
  try {
    parsed = JSON.parse(given);
  } catch {
    throw new NotAvailable("APP_VOICE_PROGRAM is not JSON: a command list and an optional env");
  }
  const { command, env: extra } = (parsed ?? {}) as { command?: unknown; env?: unknown };
  const isWords = (value: unknown): value is string[] =>
    Array.isArray(value) && value.length > 0 && value.every((word) => typeof word === "string");
  if (!isWords(command))
    throw new NotAvailable("APP_VOICE_PROGRAM needs a command: a list of words");
  const words = extra ?? {};
  if (
    typeof words !== "object" ||
    words === null ||
    !Object.values(words).every((word) => typeof word === "string")
  )
    throw new NotAvailable("APP_VOICE_PROGRAM: env must be an object of words");
  return { command: command as [string, ...string[]], env: words as Record<string, string> };
}

/** The switches of the owner for the voice, as the kernel keeps them: only the switches that are on count. */
export async function voiceFlagsOf(system: KernelClient): Promise<VoiceFlags> {
  const rows: ContractTypes["FeatureFlag"][] = [];
  for (const { flag_id } of Object.values(VOICE_FLAGS)) {
    try {
      rows.push(await system.call("flags.get", { flag_id, model_id: "*" }));
    } catch (error) {
      if (error instanceof KernelError && error.code === "ERR_NOT_FOUND") continue;
      throw error;
    }
  }
  return new VoiceFlags(rows);
}

/** The bytes of a voice note from the transport, by its reference. A transport that cannot give them makes the note fail, as a voice fails. */
export async function soundOf(url: string, mediaRef: string): Promise<Uint8Array> {
  const response = await fetch(`${url}/media?ref=${encodeURIComponent(mediaRef)}`);
  if (!response.ok) throw new Error(`the transport gave no sound: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}
