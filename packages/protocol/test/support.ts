/** Shared test helpers: where the schemas and their examples are. Not a test file. */
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

export function contractsRoot(): string {
  return process.env.HARNESS_CONTRACTS_ROOT ?? resolve(HERE, "../../../schemas");
}

function collect(dir: string, found: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) collect(path, found);
    else if (entry.endsWith(".json")) found.push(path);
  }
}

export function exampleFiles(): string[] {
  const found: string[] = [];
  collect(join(contractsRoot(), "examples"), found);
  found.sort();
  if (found.length === 0) {
    throw new Error(
      `no example files under ${contractsRoot()}/examples: schemas/ is empty or missing; ` +
        "add the schemas or set HARNESS_CONTRACTS_ROOT",
    );
  }
  return found;
}
