/** Everything that a check has written. The receipt keeps only the end of it, and what broke can stand far above. */
import { stripVTControlCharacters } from "node:util";
import type { KernelClient } from "@harness/protocol";
import { visible } from "@harness/tools/text";
import { UsageError } from "../errors.ts";
import type { Told } from "../work/turns.ts";
import type { Look } from "./look.ts";
import { checkLine } from "./receipt.ts";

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
  if (sha256 === undefined) return { ...told, output: null, redacted: false };
  const { project_id } = run.contract.project;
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
  return { ...told, output: Buffer.concat(pieces).toString("utf8"), redacted };
}

/** Without colors and signs that nobody sees: a program that was tested must not write on the terminal of its person. */
export function checkOutputText(
  { check_id, outcome, detail, output, redacted }: CheckOutput,
  look: Look,
): string {
  if (output === null)
    return `${checkLine({ check_id, outcome, detail }, look.width)}\n${look.quiet("It has kept no output.")}`;
  const [first = ""] = detail.split(": ", 1);
  const head = checkLine({ check_id, outcome, detail: first }, look.width);
  const note = redacted
    ? [look.warn("a stored secret stood in it, and stands there as stars")]
    : [];
  const text = visible(stripVTControlCharacters(output.replaceAll("\r\n", "\n"))).trimEnd();
  return [head, ...note, "", text].join("\n");
}
