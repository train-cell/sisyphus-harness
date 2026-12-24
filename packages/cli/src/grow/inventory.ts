/** What the program has, by name and by what it says it does: the look before anything grows (plan §10.7). Only names are written, never words of a person. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CORE_TOOLS } from "@harness/tools";
import type { Command } from "../command.ts";
import type { KnownFlag } from "../work/flags.ts";

export interface Named {
  readonly name: string;
  readonly summary: string;
}

export interface Inventory {
  readonly tools: readonly Named[];
  readonly commands: readonly Named[];
  readonly flags: readonly Named[];
}

/** The tools of the harness, its commands and its switches, as the look reads them. */
export function inventoryOf(
  commands: readonly Command[],
  tools: readonly string[] = CORE_TOOLS,
  flags: readonly KnownFlag[] = [],
): Inventory {
  return {
    tools: tools.map((name) => ({ name, summary: "a tool of the harness" })),
    commands: commands
      .filter((one) => one.isHidden !== true)
      .map(({ name, summary }) => ({ name, summary })),
    flags: flags.map(({ flag_id, what }) => ({ name: flag_id, summary: what })),
  };
}

/** Writes the inventory into the home of the program, and says where it is. */
export function writeInventory(folder: string, inventory: Inventory): string {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, "inventory.json");
  writeFileSync(file, `${JSON.stringify(inventory, null, 2)}\n`, { mode: 0o600 });
  return file;
}
