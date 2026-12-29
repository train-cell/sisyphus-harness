/**
 * What a change does, line by line. A yes of the person is about exactly these files (plan §7.4, H13), so all of them are shown, and the
 * digest of each one is compared with its manifest first.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { KernelClient, Proposal } from "@harness/protocol";
import { type Files, versionFiles } from "@harness/runtime";
import type { Look } from "../show/look.ts";
import type { FileChange } from "../tui/changes.ts";
import type { LearnWords } from "./learn-words.ts";
import type { Words } from "./words.ts";

type System = Pick<KernelClient, "call">;

const NOTHING: Files = new Map();

export async function filesOfChange(
  system: System,
  appHome: string,
  { candidate }: Proposal,
): Promise<FileChange[]> {
  const { artifact_id, baseline_sha256, candidate_sha256 } = candidate;
  const versionOf = async (sha256: string): Promise<Files> => {
    const manifest = await system.call("store.get_manifest", { artifact_id, sha256 });
    return versionFiles(join(appHome, "store", "artifacts"), manifest);
  };
  const [was, now] = await Promise.all([
    baseline_sha256 == null ? NOTHING : versionOf(baseline_sha256),
    versionOf(candidate_sha256),
  ]);
  // Parts of the interface: a command that shows no lines does not load them.
  const { compared } = await import("../tui/changes.ts");
  const keep = await mkdtemp(join(tmpdir(), "hc-"));
  try {
    const found: FileChange[] = [];
    // Words for a person come first, what a program reads after them.
    const isData = (path: string) => path.endsWith(".json");
    const paths = [...new Set([...was.keys(), ...now.keys()])].sort(
      (a, b) => Number(isData(a)) - Number(isData(b)) || (a < b ? -1 : 1),
    );
    for (const path of paths) {
      const [old, next] = [was.get(path), now.get(path)];
      if (old !== undefined && next !== undefined && old.equals(next)) continue;
      const change = await compared(
        keep,
        path,
        old ? readable(path, old) : null,
        readable(path, next),
      );
      found.push(next === undefined ? { ...change, how: "deleted" } : change);
    }
    return found;
  } finally {
    await rm(keep, { recursive: true, force: true });
  }
}

/** Data has one value in each line here, because in its file everything stands in one. */
export function readable(path: string, bytes: Buffer | undefined): string {
  const text = bytes?.toString("utf8") ?? "";
  if (!path.endsWith(".json")) return text;
  try {
    return `${JSON.stringify(JSON.parse(text), null, 2)}\n`;
  } catch {
    return text; // intentionally ignored: what is no data is shown as it stands
  }
}

export async function fileLines(
  files: readonly FileChange[],
  words: Words,
  look: Look,
): Promise<string[]> {
  const { diffLines } = await import("../show/diff-lines.ts");
  const { asSigns } = await import("../tui/signs.ts");
  return files.flatMap(({ path, how, lines, why }) => [
    `${look.strong(asSigns(path))}  ${look.quiet(words.files[how])}`,
    ...diffLines(lines, look, 2),
    ...(why === null ? [] : [look.quiet(`  ${why}`)]),
  ]);
}

/** The lines of a lesson as they stand in the files that a yes is about: what comes, and what goes away for it. */
export async function countedLines(
  files: readonly FileChange[],
  words: LearnWords,
  look: Look,
): Promise<string[]> {
  const { asSigns } = await import("../tui/signs.ts");
  // The model reads the words. The data beside them is for a program.
  const lines = files.flatMap((file) => (file.path.endsWith(".json") ? [] : file.lines));
  const of = (wanted: string) =>
    lines
      .filter(({ sign, text }) => sign === wanted && text.startsWith("- "))
      .map(({ text }) => `  ${look.strong(asSigns(text))}`);
  const goes = of("-");
  return [words.counts, ...of("+"), ...(goes.length === 0 ? [] : [words.goes, ...goes])];
}
