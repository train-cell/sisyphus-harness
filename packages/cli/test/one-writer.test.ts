/**
 * One program writes the ledger of a home (plan §5.2 "one SQLite writer … no extra queue or database"): the kernel. Everything else that
 * opens a database is named here with the reason why it is no second writer, so a new one is a decision and never an accident. That a second
 * kernel ends before it opens anything is in `crates/harness-kernel/tests/startup.rs`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../../..");
const OPENS = /DatabaseSync\(|sqlite3\.connect\(|Connection::open(?:_with_flags)?\(/u;

/** Each file that opens a database, and how: the text has to stand in the line that opens it or in the one that names its place. */
const OPENED: Readonly<Record<string, RegExp>> = {
  // The kernel: one connection that writes, and one that only reads.
  "crates/harness-ledger/src/open.rs": /let mut connection = Connection::open\(path\)/u,
  "crates/harness-ledger/src/ledger.rs": /SQLITE_OPEN_READ_ONLY/u,
  // Read-only looks at the ledger or at a copy of it.
  "packaging/copies.py": /\?mode=ro/u,
  "python/harness_experiments/pilot/news.py": /\?mode=ro/u,
  "python/harness_memory/vault/forget.py": /\?mode=ro&immutable=1/u,
  // In memory, to look at a text of SQL.
  "python/harness_evolve/overlay/export/parts.py": /connect\(":memory:"\)/u,
  // Files of their own: numbers that are made from the notes again, and a lock without a table.
  "python/harness_memory/search/vectors.py": /memory-vectors\.sqlite/u,
  "packages/gateways/src/whatsapp/pair-program.ts": /pairing\.lock/u,
};

const sources = (): string[] =>
  execFileSync("git", ["-C", ROOT, "ls-files", "crates", "packages", "apps", "python", "packaging"])
    .toString("utf8")
    .split("\n")
    .filter((file) => /\.(?:rs|ts|tsx|py)$/u.test(file) && !/(?:^|\/)tests?(?:\/|\.)/u.test(file));

/** The text without the tests that stand at the end of a file of Rust. */
const without = (text: string): string => text.split("#[cfg(test)]")[0] ?? "";

it("only the kernel opens the ledger to write, and every other database is named with its reason", () => {
  const found = sources().filter((file) =>
    OPENS.test(without(readFileSync(join(ROOT, file), "utf8"))),
  );
  expect(found.sort()).toEqual(Object.keys(OPENED).sort());
  for (const [file, how] of Object.entries(OPENED))
    expect(readFileSync(join(ROOT, file), "utf8"), file).toMatch(how);
});
