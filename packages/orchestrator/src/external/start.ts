/**
 * Starts the program of somebody else as one command in the sandbox of the kernel: a process group of its own, a clean environment, no
 * network, no home folder, and an end after its time. A person says yes to each start, also when a rule allows the command: such a rule was
 * made for the commands of our own agents. No review by a model stands in for that person.
 */
import { DEFAULT_SETTINGS, systemClock, type TaskContract, withGrace } from "@harness/runtime";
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

export interface Wish {
  readonly name: string;
  readonly argv: readonly string[];
  readonly wallMs: number;
  /** Asked after the yes, because a person can take hours for it: why it may not start any more, or null. */
  readonly changed: () => Promise<string | null>;
  /** Waited for right before the program starts. */
  readonly begins: () => Promise<unknown>;
}

/** An error means that nobody knows how it has ended. */
export async function start(
  { contract, kernel, approver }: Around,
  { name, argv, wallMs, changed, begins }: Wish,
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
  const { verdict, reason, ring } = await kernel.check(request, signal);
  if (verdict === "deny") return { refused: `it may not start: ${reason}` };
  // The kernel keeps no question about what the rules allow. Then only whoever sits here can answer, and reads the command in the question.
  const inKernel = verdict === "ask";
  const answer = await approver.ask(
    {
      ...{ contract, request, ring, wallMs, tool: name, inKernel, answeredBy: "person" },
      summary: inKernel ? `start ${name}` : `start ${name}: ${wordsOf(argv)}`,
      reason: inKernel ? reason : "a program of somebody else starts only when you say so",
    },
    signal,
  );
  if (!answer.yes) return { refused: `it did not start: ${answer.reason}` };
  const { approvalId } = answer;
  const why = await changed();
  if (why !== null) return { refused: `it did not start: ${why}` };
  await begins();
  let end: CommandEnd;
  try {
    const approval = approvalId === undefined ? {} : { approvalId };
    // Without a kernel its client asks again until the whole time of the program is over. The program has ended with the kernel, and nobody waits.
    const timing = { clock: systemClock, graceMs: DEFAULT_SETTINGS.graceMs };
    const command = (stop: AbortSignal) => kernel.command({ request, wallMs, ...approval }, stop);
    end = await withGrace(command, signal, timing);
  } catch (error) {
    if (error instanceof ToolError && error.effect === "none")
      return { refused: `the kernel did not start it: ${error.message}` };
    throw error;
  }
  const textOf = async ({ sha256, bytes }: CommandEnd["stdout"]) =>
    bytes === 0 ? "" : (await wholeBlob(kernel, sha256, MOST_OUTPUT_BYTES)).bytes.toString("utf8");
  return { end, wrote: { stdout: await textOf(end.stdout), stderr: await textOf(end.stderr) } };
}

/** With quotes, so that a space inside of a word is not read as the end of it. */
const wordsOf = (argv: readonly string[]): string =>
  argv
    .map((word) => (/^[\p{L}\p{N}_./:=@%+,-]+$/u.test(word) ? word : JSON.stringify(word)))
    .join(" ");
