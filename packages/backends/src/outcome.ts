/**
 * What a backend's command says to the model: how it ended, its output, and what the kernel gives back. The same words as `bash`,
 * so a model reads a container or a remote command as it reads a local one.
 */
import type { CommandEnd, KernelAccess, Outcome } from "@harness/tools";

/** The most of a stream that is read back. The rest is left out, as the bash tool leaves it out. */
const OUTPUT_BYTES = 64 * 1024;

export function verdictCode(end: CommandEnd): string | undefined {
  if (end.end === "exited" && end.code === 0) return undefined;
  return {
    exited: "ERR_EXIT_CODE",
    signal: "ERR_COMMAND_KILLED",
    deadline: "ERR_TOOL_TIMEOUT",
    output_limit: "ERR_OUTPUT_LIMIT",
    stopped: "ERR_TOOL_STOPPED",
  }[end.end];
}

export function howItEnded(end: CommandEnd): string {
  return {
    exited: `exit ${end.code}`,
    signal: `killed by signal ${end.code}`,
    deadline: "stopped, because its time was over",
    output_limit: "stopped, because it wrote too much",
    stopped: "stopped",
  }[end.end];
}

export async function textOf(kernel: KernelAccess, stream: CommandEnd["stdout"]): Promise<string> {
  if (stream.bytes === 0) return "";
  const blob = await kernel.blob(stream.sha256, 0, Math.min(stream.bytes, OUTPUT_BYTES));
  return blob.bytes.toString("utf8").trimEnd();
}

/** The outcome of a command that ended, with its output and a line that says what was done besides it. */
export async function outcomeOf(
  kernel: KernelAccess,
  end: CommandEnd,
  notes: readonly string[],
): Promise<Outcome> {
  const headline = `[${howItEnded(end)}, ${(end.duration_ms / 1_000).toFixed(1)} s]`;
  const out = await textOf(kernel, end.stdout);
  const stderr = await textOf(kernel, end.stderr);
  const parts = [headline, ...notes];
  if (out !== "") parts.push(out);
  if (stderr !== "") parts.push("[stderr]", stderr);
  const code = verdictCode(end);
  const text = parts.join("\n");
  return code === undefined
    ? { ok: true, effect: "done", text }
    : { ok: false, code, effect: "done", text };
}
