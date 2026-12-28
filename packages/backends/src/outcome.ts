/**
 * What a backend's command says to the model: how it ended, its output, and what the kernel gives back. The same words as `bash`,
 * so a model reads a container or a remote command as it reads a local one.
 */
import type { CommandEnd, KernelAccess, Outcome } from "@harness/tools";

/** The most of a stream that is read back. The rest is left out, as the bash tool leaves it out. */
const OUTPUT_BYTES = 64 * 1024;

function verdictCode(end: CommandEnd): string | undefined {
  if (end.end === "exited" && end.code === 0) return undefined;
  return {
    exited: "ERR_EXIT_CODE",
    signal: "ERR_COMMAND_KILLED",
    deadline: "ERR_TOOL_TIMEOUT",
    output_limit: "ERR_OUTPUT_LIMIT",
    stopped: "ERR_TOOL_STOPPED",
  }[end.end];
}

function howItEnded(end: CommandEnd): string {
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

/** The outcome of a command that ended, with its output. */
export async function outcomeOf(kernel: KernelAccess, end: CommandEnd): Promise<Outcome> {
  // Only a line to another computer can be open after the end. A program that has left its group there holds it, or the last of the output on
  // a slow line does, and nobody here can tell the two apart.
  const left =
    end.left_behind > 0
      ? ", and then its line was cut: something that it has started may still run there, or the last part of its output is missing"
      : "";
  const headline = `[${howItEnded(end)}, ${(end.duration_ms / 1_000).toFixed(1)} s${left}]`;
  const out = await textOf(kernel, end.stdout);
  const stderr = await textOf(kernel, end.stderr);
  const parts = [headline];
  if (out !== "") parts.push(out);
  if (stderr !== "") parts.push("[stderr]", stderr);
  const code = verdictCode(end);
  const text = parts.join("\n");
  const effect = end.has_begun ? "done" : "none";
  return code === undefined ? { ok: true, effect, text } : { ok: false, code, effect, text };
}
