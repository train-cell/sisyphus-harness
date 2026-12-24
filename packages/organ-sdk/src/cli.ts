#!/usr/bin/env node
/**
 * `organ-sdk check <folder>`: runs the conformance kit on a plugin folder. The kit starts its own kernel in a home of its own, in a
 * temporary folder, and stops it again, so no home of the owner is read or written. Prints the report as JSON. Exits 0 when every check
 * passes, 1 when one fails, and 2 when the kit could not run. The kernel binary is named by HARNESS_KERNEL_BIN.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPlugin } from "./check.ts";
import { OrganError } from "./errors.ts";
import { loadSource, type Plugin } from "./plugin.ts";
import { receiptOf } from "./receipt.ts";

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
  let plugin: Plugin;
  try {
    plugin = loadSource(realpathSync(folder));
  } catch (error) {
    if (error instanceof OrganError) {
      process.stderr.write(`organ-sdk: ${error.code}: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "oc-")));
  try {
    const conformance = await checkPlugin(plugin, { scratch });
    const report = JSON.stringify(
      {
        receipt: receiptOf(conformance),
        negative_declared: conformance.negative_declared,
        negative_duplicates: conformance.negative_duplicates,
        negative_trivial: conformance.negative_trivial,
        negative_total: conformance.negative_total,
        negative_refused: conformance.negative_refused,
        positive_accepted: conformance.positive_accepted,
        prompt_tokens: conformance.prompt_tokens,
        checks: conformance.checks,
      },
      null,
      2,
    );
    const out = flag(args, "--out");
    if (out !== undefined) writeFileSync(out, `${report}\n`, { mode: 0o600 });
    process.stdout.write(`${report}\n`);
    return conformance.passed ? 0 : 1;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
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
