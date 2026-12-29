/**
 * The lines of a change that no question in the kernel is about, because only a hook asks (D240). They come from the same change that the tool told, so
 * the form in which a model wrote its edit makes no difference. Nothing of the project is written.
 */
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { isPrivateFile } from "@harness/importers";
import { BRAND, type FilesChange, type FileToChange } from "@harness/protocol";
import { type FileAsked, withoutKeysIn } from "@harness/tools";

/** The project names its files with `/`. */
const nameIn = (root: string, path: string): string => relative(root, path).split(sep).join("/");

/** Without the lines of files that may hold keys. The digests stay, so a yes is for exactly the same. */
export const withoutPrivate = (
  root: string,
  paths: readonly string[],
  { tool, files }: FilesChange,
): FilesChange => ({
  tool,
  files: files.map((file, at) => {
    if (!isPrivateFile(nameIn(root, paths[at] ?? ""))) return file;
    const { edit: _lines, ...digests } = file;
    return { ...digests, why: "private" };
  }),
});

export async function filesHere(
  root: string,
  paths: readonly string[],
  change: FilesChange,
): Promise<readonly FileAsked[]> {
  // Only this program can read the folder, and it goes with the question.
  const keep = await mkdtemp(join(tmpdir(), `${BRAND.command}-asked-`));
  try {
    const found: FileAsked[] = [];
    for (const [at, file] of withoutPrivate(root, paths, change).files.entries())
      found.push(await fileHere(root, keep, paths[at] ?? "", file));
    return found;
  } finally {
    await rm(keep, { recursive: true, force: true });
  }
}

async function fileHere(
  root: string,
  keep: string,
  path: string,
  { edit, why, before_sha256, after_sha256 }: FileToChange,
): Promise<FileAsked> {
  const file = { path: nameIn(root, path), before_sha256, after_sha256 };
  const none = {
    ...file,
    added: null,
    removed: null,
    missing: 0,
    partial: 0,
    why: why ?? null,
    lines: [],
  };
  if (edit === undefined) return none;
  const before = before_sha256 === null ? null : await readFile(path);
  // The tool refuses such a file when it writes. Until then nobody can say what would come out.
  if (before !== null && createHash("sha256").update(before).digest("hex") !== before_sha256)
    return { ...none, missing: 1 };
  const old = before ?? Buffer.alloc(0);
  const parts = [old.subarray(0, edit.at), edit.text, old.subarray(edit.at + edit.gone)];
  const now = parts.map((part) => part.toString("utf8")).join("");
  // Only with a question about a file: no other start of a command waits for it (plan §7.8).
  const { compared } = await import("../tui/changes.ts");
  const seen = await compared(keep, file.path, before?.toString("utf8") ?? null, now);
  const lines = withoutKeysIn(seen.lines);
  const partial = lines.filter(({ text }, at) => text !== seen.lines[at]?.text).length;
  const { added, removed, missing = 0 } = seen;
  return { ...file, added, removed, missing, partial, why: null, lines };
}
