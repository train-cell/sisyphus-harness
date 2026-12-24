/**
 * What the model of a review has to read besides the command: the files that it names, and all that it starts. The kernel says which files
 * these are, which of them run and what is in them, by their digest, and it takes a yes only for exactly this content. What cannot be shown
 * whole is for a person.
 */
import { createHash } from "node:crypto";
import { constants, type FileHandle, open } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { commandIn, type ReadFile } from "@harness/orchestrator";
import type { KernelClient } from "@harness/protocol";
import type { RunGrant } from "@harness/runtime";
import type { Question } from "@harness/tools";
import { visible } from "@harness/tools/text";

/** A small model reads this much with care. */
const MOST_BYTES = 32 << 10;
const MOST_IN_ALL = 64 << 10;
/** Nobody has to read them to know what a command does with them, as long as it does not start them. */
const DATA = /^\.(?:md|txt|csv|tsv|log|lock|json|pdf|png|jpe?g|gif|webp|ico|woff2?)$/i;

type Asking = {
  readonly system: Pick<KernelClient, "call">;
  readonly run: RunGrant["run"];
};

const WHOLE = /^[0-9a-f]{64}$/;

/** The files, or in words why nobody can judge them at a glance. */
export async function namedFiles(
  { system, run }: Asking,
  { request }: Question,
): Promise<readonly ReadFile[] | string> {
  if (request === null || commandIn(request) === null) return "it is no command";
  const { run_id, contract } = run;
  const { root } = contract.project;
  const now = await system.call("trust.check_permission", { run_id, request, files: true });
  if (now.verdict !== "ask") return "the rules say something else about it by now";
  // Only with the files the kernel has looked at what git has of the project, so it can know now what it did not know when the tool asked.
  if (now.answered_by !== "review") return now.reason;
  const files: ReadFile[] = [];
  let left = MOST_IN_ALL;
  for (const { name, content, runs } of now.files ?? []) {
    if (name === "") return content;
    if (!WHOLE.test(content)) return `nobody can look at ${name}`;
    if (!runs && DATA.test(extname(name))) {
      files.push({ name, content, text: null });
      continue;
    }
    const text = await textIn(resolve(root, name), Math.min(left, MOST_BYTES), content);
    if (text === null) return `${name} cannot be shown whole, so nobody can say what it does`;
    left -= Buffer.byteLength(text);
    files.push({ name, content, text });
  }
  return files;
}

/** The text of a file, or null when it is too long, no text, not the content that the kernel has seen, or has signs that nobody sees. */
async function textIn(place: string, most: number, digest: string): Promise<string | null> {
  let file: FileHandle;
  try {
    // A pipe with a known name would wait for somebody who writes, and a link leads to another file than the kernel has seen.
    file = await open(place, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  } catch {
    // intentionally ignored: null says that nobody can show it
    return null;
  }
  try {
    const { size } = await file.stat().then((stat) => (stat.isFile() ? stat : { size: -1 }));
    if (size < 0 || size > most) return null;
    const bytes = await file.readFile();
    if (createHash("sha256").update(bytes).digest("hex") !== digest) return null;
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replaceAll("\r\n", "\n");
    return visible(text) === text ? text : null;
  } catch {
    // intentionally ignored: what is no text cannot be shown
    return null;
  } finally {
    await file.close();
  }
}
