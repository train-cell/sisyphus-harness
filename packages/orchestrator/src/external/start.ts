/**
 * Starts the program of somebody else as one command in the sandbox of the kernel: a process group of its own, a clean environment, no
 * network, no home folder, and an end after its time. A person says yes to each start, because no rule of ours allows such a program.
 */
import type { TaskContract } from "@harness/runtime";
import {
  type ActionRequest,
  type Approver,
  type CommandEnd,
  type KernelAccess,
  ToolError,
  wholeBlob,
} from "@harness/tools";
import type { Wrote } from "./worker.ts";

/** A longer command is not read by the rules of the kernel (`MAX_TEXT`). The rest is room for its quotes. */
const MOST_COMMAND_BYTES = 60 * 1024;
/** The kernel ends whoever writes more than this. */
const MOST_OUTPUT_BYTES = 8 << 20;

export interface Around {
  readonly contract: TaskContract;
  readonly kernel: Pick<KernelAccess, "check" | "command" | "blob">;
  readonly approver: Pick<Approver, "ask">;
}

export type Started =
  | { readonly end: CommandEnd; readonly wrote: Wrote }
  /** It did not begin. */
  | { readonly refused: string };

/** `begins` is waited for right before the program starts. An error means that nobody knows how it has ended. */
export async function start(
  { contract, kernel, approver }: Around,
  name: string,
  argv: readonly string[],
  wallMs: number,
  begins: () => Promise<unknown>,
  signal: AbortSignal,
): Promise<Started> {
  const size = Buffer.byteLength(argv.join(" "));
  if (size > MOST_COMMAND_BYTES)
    return {
      refused: `what it is to do is too long by ${size - MOST_COMMAND_BYTES} bytes. Put the text into a file of the project and name it`,
    };
  const request: ActionRequest = {
    permission: "process_exec",
    tool_class: "shell",
    command: { argv: [...argv] },
  };
  const { verdict, reason, answered_by, ring } = await kernel.check(request, signal);
  if (verdict === "deny") return { refused: `it may not start: ${reason}` };
  let approval: { readonly approvalId?: string } = {};
  if (verdict === "ask") {
    const answer = await approver.ask(
      {
        ...{ contract, request, reason, ring, wallMs, tool: name, inKernel: true },
        ...{ summary: `start ${name}`, answeredBy: answered_by ?? "person" },
      },
      signal,
    );
    if (!answer.yes) return { refused: `it did not start: ${answer.reason}` };
    if (answer.approvalId !== undefined) approval = { approvalId: answer.approvalId };
  }
  await begins();
  let end: CommandEnd;
  try {
    end = await kernel.command({ request, wallMs, ...approval }, signal);
  } catch (error) {
    if (error instanceof ToolError && error.effect === "none")
      return { refused: `the kernel did not start it: ${error.message}` };
    throw error;
  }
  const textOf = async ({ sha256, bytes }: CommandEnd["stdout"]) =>
    bytes === 0 ? "" : (await wholeBlob(kernel, sha256, MOST_OUTPUT_BYTES)).bytes.toString("utf8");
  return { end, wrote: { stdout: await textOf(end.stdout), stderr: await textOf(end.stderr) } };
}
