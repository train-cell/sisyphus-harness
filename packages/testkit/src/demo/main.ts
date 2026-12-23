/**
 * The demo entry point: `node packages/testkit/src/demo/main.ts [--json] [--blocked-network]`, called by
 * scripts/demo.sh. Exit codes follow plan H12: 0 success, 1 a check or score is wrong, 2 invalid request,
 * 6 something that the demo needs is not available.
 */
import { fileURLToPath } from "node:url";
import { TestkitError } from "../errors.ts";
import { renderJson, renderText } from "./report.ts";
import { type DemoOptions, runDemo } from "./run-demo.ts";

const EXIT_CODES: Readonly<Record<string, number>> = {
  ERR_DEMO_ARGS: 2,
  ERR_DEMO_SANDBOX: 6,
  ERR_WORLD_GIT_MISSING: 6,
};

export interface MainOptions extends Omit<DemoOptions, "blockedNetwork"> {
  print: (text: string) => void;
  printError: (text: string) => void;
}

function parseArgs(args: readonly string[]): { json: boolean; blockedNetwork: boolean } {
  const known = ["--json", "--blocked-network"];
  const unknown = args.find((arg) => !known.includes(arg));
  if (unknown !== undefined)
    throw new TestkitError(
      "ERR_DEMO_ARGS",
      `unknown argument ${unknown}; use --json or --blocked-network`,
    );
  return { json: args.includes("--json"), blockedNetwork: args.includes("--blocked-network") };
}

/** Runs the demo, prints its report and returns the exit code. */
export async function main(args: readonly string[], options: MainOptions): Promise<number> {
  try {
    const { json, blockedNetwork } = parseArgs(args);
    const report = await runDemo({ ...options, blockedNetwork });
    options.print(json ? renderJson(report) : renderText(report));
    return report.failures.length === 0 ? 0 : 1;
  } catch (error) {
    options.printError(`${error instanceof Error ? error.message : String(error)}\n`);
    return (error instanceof TestkitError ? EXIT_CODES[error.code] : undefined) ?? 1;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), {
    data: fileURLToPath(new URL("../../../../evals/dev/demo/", import.meta.url)),
    sandbox: process.env.HARNESS_DEMO_SANDBOX ?? null,
    print: (text) => process.stdout.write(text),
    printError: (text) => process.stderr.write(text),
  });
}
