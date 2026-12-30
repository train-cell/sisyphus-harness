/**
 * The kit as the kernel starts it (`promotion.check_part`, decision D50): one JSON document comes in over the input, one goes out: the
 * report, or `error` and `detail` when there is none, as the judge of the core says it. It exits with 0 when it has said one of the two. It
 * ends by itself when its time is over, when it is told to, and when the kernel that has started it is gone, because nobody reads the
 * answer then. Its own kernel ends before it in each of these cases.
 */
import { writeSync } from "node:fs";
import { text } from "node:stream/consumers";
import { stopKernels } from "./kernel-home.ts";
import { reportOn } from "./report.ts";

interface Question {
  /** The version that is checked, as the store of the kernel has laid it out. */
  readonly folder: string;
  /** A folder for the kit alone. Its name is short, because the address of a kernel has to be. */
  readonly scratch: string;
  readonly kernel: string;
  readonly limit_ms: number;
}

const LOOK_MS = 500;
const NO_WORD = 3;

/** A second reason to leave changes nothing. */
let leaving: Promise<void> | undefined;

function leave(why: string): Promise<void> {
  leaving ??= (async () => {
    process.stderr.write(`the kit ends without an answer: ${why}\n`);
    const code = tell(why);
    try {
      await stopKernels();
    } finally {
      process.exit(code);
    }
  })();
  return leaving;
}

/** Says why there is no answer, and gives the code to exit with. */
function tell(why: string): number {
  try {
    writeSync(1, `${JSON.stringify({ error: "ERR_KIT_SILENT", detail: why })}\n`);
    return 0;
  } catch {
    // intentionally ignored: whoever has asked is gone, and nobody else reads it
    return NO_WORD;
  }
}

/** The words of an error, with its code when it has one: a refusal of the kernel and a limit of time are told apart by it. */
function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return "code" in error ? `${error.message} (${String(error.code)})` : error.message;
}

const parent = process.ppid;
const watch = setInterval(() => {
  if (process.ppid !== parent) void leave("the kernel that has asked is gone");
}, LOOK_MS);
process.once("SIGTERM", () => void leave("it was told to"));

try {
  const question = JSON.parse(await text(process.stdin)) as Question;
  const limit = setTimeout(() => void leave("its time is over"), question.limit_ms);
  const report = await reportOn(question.folder, question.scratch, question.kernel);
  if (leaving === undefined) process.stdout.write(`${JSON.stringify(report)}\n`);
  clearTimeout(limit);
} catch (error) {
  await leave(reasonOf(error));
} finally {
  clearInterval(watch);
}
