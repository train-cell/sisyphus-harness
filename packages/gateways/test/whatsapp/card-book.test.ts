/** The book of the cards after a damage (plan §13 function 3): a number that the owner has read names no second question. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { CardBook } from "../../src/whatsapp/approvals.ts";
import { ensurePluginFolder, inside } from "../../src/whatsapp/paths.ts";

it("the numbers go on behind a damaged book, also when the program starts again before the next card", () => {
  const home = mkdtempSync(join(tmpdir(), "wa-book-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  ensurePluginFolder(home);
  const file = inside(home, "cards.json");
  CardBook.open(home).add({ n: 7, approval_id: "one", chat_id: "15555550100", sent_ms: 0 });
  writeFileSync(file, readFileSync(file, "utf8").slice(0, -20));
  expect(CardBook.open(home).next()).toBe(8);
  // Nothing was asked in the meantime, so the new book has no card yet.
  expect(CardBook.open(home).next()).toBe(8);
});
