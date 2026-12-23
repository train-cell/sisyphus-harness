/** The cases of `evals/contracts`, which this package did not write. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function contractCases<T>(name: string): T {
  const file = fileURLToPath(new URL(`../../../../evals/contracts/${name}.json`, import.meta.url));
  return JSON.parse(readFileSync(file, "utf8")) as T;
}
