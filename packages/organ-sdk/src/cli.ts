#!/usr/bin/env node
/**
 * `organ-sdk check <folder>`: runs the conformance kit on a plugin folder. The kit starts its own kernel in a home of its own, in a
 * temporary folder, and stops it again, so no home of the owner is read or written. Prints the report as JSON. Exits 0 when every check
 * passes, 1 when one fails, and 2 when the kit could not run. The kernel binary is named by HARNESS_KERNEL_BIN.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stopKernels } from "./kernel-home.ts";
import { reportOn } from "./report.ts";

const INTERRUPTED = 130;

function flag(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
}

async function main(args: readonly string[]): Promise<number> {
  const [command, folder] = args;
  if (command !== "check" || folder === undefined) {
    process.stderr.write("usage: organ-sdk check <folder> [--out <file>]\n");
    return 2;
  }
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "oc-")));
  const remove = () => rmSync(scratch, { recursive: true, force: true });
  process.once("SIGINT", () => {
    void stopKernels().finally(() => {
      remove();
      process.exit(INTERRUPTED);
    });
  });
  try {
    const report = await reportOn(realpathSync(folder), scratch);
    const text = JSON.stringify(report, null, 2);
    const out = flag(args, "--out");
    if (out !== undefined) writeFileSync(out, `${text}\n`, { mode: 0o600 });
    process.stdout.write(`${text}\n`);
    return report.passed ? 0 : 1;
  } finally {
    remove();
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
