/** Everything that a check has written. The receipt keeps only the end of it, and what broke can stand far above. */
import { stripVTControlCharacters } from "node:util";
import type { KernelClient } from "@harness/protocol";
import { visible } from "@harness/tools/text";
import { UsageError } from "../errors.ts";
import type { Told } from "../work/turns.ts";
import type { Look } from "./look.ts";
import { checkLine } from "./receipt.ts";

type Checked = NonNullable<Told["run"]["receipt"]>["checks"][number];

const HANDLE = /^evidence:\/\/([0-9a-f]{64})$/;
/** What the kernel gives in one answer. */
const PIECE_BYTES = 1 << 20;

export interface CheckOutput {
  readonly run_id: string;
  readonly check_id: string;
  readonly outcome: string;
  readonly detail: string;
  /** Null when the check has written nothing, or nothing of it was kept. */
  readonly output: string | null;
  /** What it has written as errors, when `output` is what it has written beside them. */
  readonly errors: string | null;
  /** A stored secret stood in it, and stands there as stars now. */
  readonly redacted: boolean;
}

export async function checkOutputOf(
  system: KernelClient,
  { run }: Pick<Told, "run">,
  check_id: string,
): Promise<CheckOutput> {
  const checks = run.receipt?.checks;
  if (checks === undefined)
    throw new UsageError("this run has not ended, and its checks are kept with its end");
  const check = checks.find((one) => one.check_id === check_id);
  if (check === undefined)
    throw new UsageError(
      checks.length === 0
        ? "this run had no check"
        : `this run has the checks ${checks.map((one) => one.check_id).join(", ")}`,
    );
  const { outcome, detail, evidence } = check;
  const sha256 = HANDLE.exec(evidence ?? "")?.[1];
  const told = { run_id: run.run_id, check_id, outcome, detail };
  if (sha256 === undefined) return { ...told, output: null, errors: null, redacted: false };
  const { project_id } = run.contract.project;
  const output = await keptAt(system, project_id, sha256);
  const second = await errorsOf(system, run.run_id, check);
  const errors = second === null ? null : await keptAt(system, project_id, second);
  const redacted = output.redacted || errors?.redacted === true;
  return { ...told, output: output.text, errors: errors?.text ?? null, redacted };
}

/** The receipt names one output of the command. The record of the run has the other one beside it, when there was one. */
async function errorsOf(
  system: KernelClient,
  run_id: string,
  { check_id, evidence }: Checked,
): Promise<string | null> {
  let found: string | null = null;
  for (let after_seq = 0; ; ) {
    const page = await system.call("run.events", { run_id, after_seq, limit: 500 });
    for (const { payload } of page.events) {
      const said = payload as Readonly<Record<string, unknown>>;
      // A check that did not pass can come again, and the receipt has the last one.
      if (said.phase === "check" && said.check_id === check_id && said.evidence === evidence)
        found = HANDLE.exec(String(said.errors))?.[1] ?? null;
    }
    after_seq = page.last_seq;
    if (page.events.length === 0 || after_seq >= page.head_seq) return found;
  }
}

async function keptAt(system: KernelClient, project_id: string, sha256: string) {
  const pieces: Buffer[] = [];
  let redacted = false;
  for (let offset = 0, total = 1; offset < total; ) {
    const asked = { sha256, project_id, offset, length: PIECE_BYTES, redacted: true };
    const piece = await system.call("store.get_blob", asked);
    if (piece.length === 0) break;
    pieces.push(Buffer.from(piece.data_hex, "hex"));
    redacted ||= piece.redacted === true;
    offset += piece.length;
    total = piece.total;
  }
  return { text: Buffer.concat(pieces).toString("utf8"), redacted };
}

/** Without colors and signs that nobody sees: a program that was tested must not write on the terminal of its person. */
export function checkOutputText(
  { check_id, outcome, detail, output, errors, redacted }: CheckOutput,
  look: Look,
): string {
  if (output === null)
    return `${checkLine({ check_id, outcome, detail }, look.width)}\n${look.quiet("It has kept no output.")}`;
  const [first = ""] = detail.split(": ", 1);
  const head = checkLine({ check_id, outcome, detail: first }, look.width);
  const note = redacted
    ? [look.warn("a stored secret stood in it, and stands there as stars")]
    : [];
  const more =
    errors === null ? [] : ["", look.quiet("What it has written as errors:"), shown(errors)];
  return [head, ...note, "", shown(output), ...more].join("\n");
}

const shown = (text: string): string =>
  visible(stripVTControlCharacters(text.replaceAll("\r\n", "\n"))).trimEnd();
