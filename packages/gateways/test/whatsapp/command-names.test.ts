/**
 * The commands that have a Greek name beside the English one (plan §13, the six functions; seventh brief point 7). One table for both
 * languages: `/help` and `/βοήθεια` show it, and the guide lists the same names with the same English description. A change in one of the
 * three is noticed here.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { helpText } from "../../src/whatsapp/answer.ts";
import { COMMAND_NAMES } from "../../src/whatsapp/commands.ts";
import { say } from "../../src/whatsapp/words.ts";

const GUIDE = readFileSync(
  fileURLToPath(new URL("../../../../docs/guides/WHATSAPP.md", import.meta.url)),
  "utf8",
);

/** A name as a cell of the guide's table shows it: in code, with a bar escaped. */
const cell = (name: string): string => `\`${name.replaceAll("|", "\\|")}\``;

describe("the names of the commands, one table for both languages", () => {
  it("help shows every row of the table, in both names and with the description of each command", () => {
    const english = helpText("en");
    const greek = helpText("el");
    for (const row of COMMAND_NAMES) {
      const description = say(`help_${row.command}` as const, "en");
      expect(english).toContain(`${row.english} · ${row.greek} — ${description}`);
      expect(greek).toContain(`${row.english} · ${row.greek}`);
    }
  });

  it("the guide lists every row of the table, with the same names and the same English description", () => {
    for (const row of COMMAND_NAMES) {
      const description = say(`help_${row.command}` as const, "en");
      expect(GUIDE).toContain(`| ${cell(row.english)} | ${cell(row.greek)} | ${description} |`);
    }
  });
});
