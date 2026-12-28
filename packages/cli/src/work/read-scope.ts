/**
 * What a read of the read cache is checked against before the cache answers from memory (plan H6). Only `read` has a memory: what a job, a
 * web page, a person, a helper or a server of tools says next time is no matter of the files, and an index or a language server knows files
 * that git does not see. Git sees what it tracks, and a file that it ignores can change with no change of git at all. So a read of a file
 * also carries that file's size and times: a file that has changed is read again. A folder, a file that is not there, and a file outside the
 * project have no answer from memory.
 */
import { statSync } from "node:fs";
import { type GitRunner, readGit } from "@harness/context";
import { placeOf } from "@harness/tools";

const READ = "read";
/** A stored output is named by the digest of its bytes, so it has no file to look at. */
const HANDLE = /^evidence:\/\/[0-9a-f]{64}$/;

/** How the file of one read is now, or null when nobody can say it. */
export async function readScopeOf(
  head: string,
  tool: string,
  values: unknown,
  root: string,
): Promise<string | null> {
  if (tool !== READ) return null;
  const given = (values as { readonly path?: unknown } | null)?.path;
  if (typeof given !== "string" || given === "") return null;
  if (HANDLE.test(given)) return head;
  try {
    const place = await placeOf(root, given);
    const found = statSync(place.absolute, { bigint: true });
    if (!found.isFile()) return null;
    return `${head} ${found.size}:${found.mtimeNs}:${found.ctimeNs}:${found.ino}`;
  } catch {
    // intentionally ignored: a file that is not there, or one outside the project, is read again, and that read says why
    return null;
  }
}

/**
 * The scope of one read in a project with git: the commit, when the tree that git sees is clean, and the file of the read after it.
 * A tree with a change has no answer from memory at all. Git is asked only about a read, because no other tool has a memory.
 */
export async function scopeOfRead(
  git: GitRunner,
  root: string,
  tool: string,
  values: unknown,
): Promise<string | null> {
  if (tool !== READ) return null;
  const state = await readGit(git);
  const head =
    state === null || state.head === null || state.changed.length > 0 ? null : state.head;
  return head === null ? null : readScopeOf(head, tool, values, root);
}
