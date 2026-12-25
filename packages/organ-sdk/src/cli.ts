#!/usr/bin/env node
/**
 * `organ-sdk check <folder>`: runs the conformance kit on a plugin folder. The kit starts its own kernel in a home of its own, in a
 * temporary folder, and stops it again, so no home of the owner is read or written. Prints the report as JSON. Exits 0 when every check
 * passes, 1 when one fails, and 2 when the kit could not run. A signal that ends it ends its kernel first and removes the temporary
 * folder. The kernel binary is named by HARNESS_KERNEL_BIN.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { stopKernels } from "./kernel-home.ts";
import { reportOn } from "./report.ts";

const USAGE = "usage: organ-sdk check <folder> [--out <file>]\n";
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** What was asked, or null when it is not the one command that there is. An option that nobody reads is refused, not passed over. */
function asked(args: readonly string[]): { folder: string; out?: string } | null {
  try {
    const { positionals, values } = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: { out: { type: "string" } },
    });
    const [command, folder, ...more] = positionals;
    if (command !== "check" || folder === undefined || more.length > 0) return null;
    return values.out === undefined ? { folder } : { folder, out: values.out };
  } catch {
    // intentionally ignored: the caller answers with the usage
    return null;
  }
}

async function main(args: readonly string[]): Promise<number> {
  const question = asked(args);
  if (question === null) {
    process.stderr.write(USAGE);
    return 2;
  }
  const folder = realpathSync(question.folder);
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "oc-")));
  const remove = () => rmSync(scratch, { recursive: true, force: true });
  let isLeaving = false;
  for (const signal of SIGNALS)
    process.on(signal, () => {
      if (isLeaving) return;
      isLeaving = true;
      void stopKernels().finally(() => {
        remove();
        process.exit(128 + constants.signals[signal]);
      });
    });
  try {
    const report = await reportOn(folder, scratch);
    const text = `${JSON.stringify(report, null, 2)}\n`;
    if (question.out !== undefined) writeFileSync(question.out, text, { mode: 0o600 });
    process.stdout.write(text);
    return report.passed ? 0 : 1;
  } finally {
    // After a signal the folder goes when the kernel in it has ended, and not before.
    if (!isLeaving) remove();
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`organ-sdk: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  },
);
