/** What the program has, by name and by what it says it does: the look before anything grows (plan §10.7). Only names are written, never words of a person. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CORE_TOOLS } from "@harness/tools";
import type { Command } from "../command.ts";
import type { KnownFlag } from "../work/flags.ts";
import { COMMANDS_EL, FLAGS_EL, TOOLS_EL } from "./greek.ts";

export interface Named {
  readonly name: string;
  readonly summary: string;
  /** What a Greek person calls it, and the sentence for them. */
  readonly called?: string;
  readonly greek?: string;
}

export interface Inventory {
  readonly tools: readonly Named[];
  readonly commands: readonly Named[];
  readonly flags: readonly Named[];
}

/**
 * What a run can do with each tool that it always has, in the words of somebody who asks for it. The texts for the model stand in
 * `packages/tools`, and they speak of handles and limits.
 */
const DOES: Readonly<Record<string, string>> = {
  read: "reads a file",
  edit: "changes lines in a file",
  write: "writes a new file",
  bash: "runs a command or a program of the project in the sandbox",
  code: "runs a short script that calls the other tools",
  tool_search: "finds other tools and loads them",
};

/** The tools of the harness, its commands and its switches, as the look reads them. */
export function inventoryOf(
  commands: readonly Command[],
  flags: readonly KnownFlag[],
  tools: readonly string[] = CORE_TOOLS,
): Inventory {
  return {
    tools: tools.map((name) => named(name, DOES[name] ?? "", TOOLS_EL)),
    commands: commands
      .filter((one) => one.isHidden !== true)
      .map(({ name, summary }) => named(name, summary, COMMANDS_EL)),
    flags: flags.map(({ flag_id, what }) => named(flag_id, what, FLAGS_EL)),
  };
}

function named(name: string, summary: string, table: typeof TOOLS_EL): Named {
  const greek = table[name];
  return { name, summary, ...(greek === undefined ? {} : { called: greek[0], greek: greek[1] }) };
}

/** Writes the inventory into the home of the program, and says where it is. */
export function writeInventory(folder: string, inventory: Inventory): string {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, "inventory.json");
  writeFileSync(file, `${JSON.stringify(inventory, null, 2)}\n`, { mode: 0o600 });
  return file;
}
