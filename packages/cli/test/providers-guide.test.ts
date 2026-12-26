/** `docs/guides/PROVIDERS.md` says what the program does: its addresses, its checks, its servers and its command lines (plan §16.3, §16.4). */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BRAND } from "@harness/protocol";
import { CONFORMANCE_CHECKS } from "@harness/runtime";
import { expect, it } from "vitest";
import { KINDS } from "../../runtime/test/support/played-servers.ts";
import { commandIn, readArguments } from "../src/arguments.ts";
import { COMMANDS } from "../src/commands.ts";
import { KNOWN_PROVIDERS } from "../src/models/known.ts";

const GUIDE = resolve(fileURLToPath(import.meta.url), "../../../../docs/guides/PROVIDERS.md");
const text = readFileSync(GUIDE, "utf8");
const rows = text
  .split("\n")
  .filter((line) => line.startsWith("| "))
  .map((line) => line.split("|").map((cell) => cell.trim()));

it("names each provider with its address, its form and the page of its prices", () => {
  for (const { id, base_url, dialect, prices } of KNOWN_PROVIDERS)
    expect(rows).toContainEqual([
      ...["", `\`${id}\``, `\`${base_url}\``, `\`${dialect}\``, `<${prices}>`, ""],
    ]);
});

it("explains each check in its order, and each kind of server that is played", () => {
  const first = rows.map(([, cell = ""]) => cell);
  expect(first.filter((cell) => CONFORMANCE_CHECKS.some((one) => cell === `\`${one}\``))).toEqual(
    CONFORMANCE_CHECKS.map((one) => `\`${one}\``),
  );
  expect(first).toEqual(expect.arrayContaining(KINDS.map(({ name }) => name)));
});

it("shows only command lines that the program takes", () => {
  const lines = [...text.matchAll(/^```bash\n([\s\S]*?)^```$/gm)]
    .flatMap(([, body = ""]) => body.split("\n"))
    .map((line) => line.replace(/\s#.*$/, "").trim())
    .filter((line) => line !== "");
  expect(lines.length).toBeGreaterThan(5);
  for (const line of lines) {
    const [program, ...words] = line.split(/\s+/);
    expect(program).toBe(BRAND.command);
    const found = commandIn(words, COMMANDS);
    if (found === null) throw new Error(`no such command: ${line}`);
    expect(() => readArguments(found.command, found.rest), line).not.toThrow();
  }
});
