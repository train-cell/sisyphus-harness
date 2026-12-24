/**
 * The answers to the commands of H15 that the kernel can give today (plan H15, function 6). Each answer is built from what the kernel says
 * at the time it is asked. A command that is not connected yet says so, in the language of the message, and does nothing.
 */
import type { KernelClient } from "@harness/protocol";
import type { Command } from "./commands.ts";
import { type Language, say } from "./words.ts";

interface ResourceStatus {
  readonly clients: number;
  readonly max_clients: number;
  readonly free_bytes: number | null;
}

/** The number of questions that wait for a person, as the kernel lists them. */
async function waitingApprovals(kernel: KernelClient): Promise<number> {
  const { questions } = await kernel.call("trust.approval_list", {});
  return questions.length;
}

/** `/status`: what the kernel says about its connections, its disk and the questions that wait. */
export async function statusText(kernel: KernelClient, language: Language): Promise<string> {
  const resources = (await kernel.call("kernel.resource_status", {})) as unknown as ResourceStatus;
  const disk =
    resources.free_bytes === null
      ? say("disk_unknown", language)
      : `${Math.floor(resources.free_bytes / 1_000_000_000)} GB`;
  return say("status_line", language, {
    clients: String(resources.clients),
    max: String(resources.max_clients),
    disk,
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

/** The answer to one command. The commands that need a run, a memory or a voice are not connected yet, and they say so. */
export async function answerCommand(
  kernel: KernelClient,
  language: Language,
  command: Command,
): Promise<string> {
  switch (command.kind) {
    case "status":
      return statusText(kernel, language);
    case "models":
      return modelsText(kernel, language);
    case "screenshot":
      return say("screenshot_off", language);
    case "away":
      return say("away_later", language);
    case "unknown_slash":
      return say("unknown_command", language);
    default:
      return say("not_built", language);
  }
}
