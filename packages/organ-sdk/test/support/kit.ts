/** The kit on a folder, with a kernel of its own, as `organ-sdk check` runs it. */
import { readdirSync } from "node:fs";
import { expect } from "vitest";
import { type Check, type Conformance, checkPlugin, loadSource } from "../../src/index.ts";
import { shortScratch } from "./folder.ts";

/** A check starts a kernel and some thirty programs, and the computer has other work too. */
export const KIT_WAIT = 300_000;

export async function kit(root: string): Promise<Conformance> {
  const scratch = shortScratch();
  const conformance = await checkPlugin(loadSource(root), { scratch });
  // The kit keeps nothing: its own home, its copies and its candidates are gone when it returns.
  expect(readdirSync(scratch)).toEqual([]);
  return conformance;
}

export function check(conformance: Conformance, id: string): Check {
  const found = conformance.checks.find((item) => item.id === id);
  if (found === undefined) throw new Error(`no check ${id}`);
  return found;
}

/** Every check that failed, one line each. Empty when all have passed. */
export function failing(conformance: Conformance): string {
  return conformance.checks
    .filter((item) => !item.ok)
    .map((item) => `${item.id}|${item.code}|${item.detail}`)
    .join("\n");
}
