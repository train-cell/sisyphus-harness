/**
 * `AGENTS.md` and `CLAUDE.md`, read in place (plan §7.7). They tell the model how the project works. They come from whoever
 * wrote the project, so they give no right: the kernel decides as before.
 */
import { below, type Source, type Text } from "./source.ts";

export interface Instruction {
  readonly path: string;
  readonly text: string;
  readonly sha256: string;
}

const NAMES = ["AGENTS.md", "CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"];
/** Whether whoever works on the project, or in one folder of it, is told what this file says. */
export const isInstruction = (path: string): boolean =>
  NAMES.some((name) => path === name || path.endsWith(`/${name}`));
/** How many files can name each other in a row. */
const MOST_STEPS = 5;
const MOST_FILES = 50;
/** All of them together. They are in every request, so a long one costs at every step. */
export const MOST_INSTRUCTION_BYTES = 32 << 10;

/** The instructions of one folder, each file once, also when one names or links to the other. */
export async function instructionsIn(
  source: Source,
  folder = ".",
  names: readonly string[] = NAMES,
): Promise<Instruction[]> {
  const found = new Map<string, Text>();
  for (const name of names) await take(source, below(folder, name), 0, found);
  const same = new Set<string>();
  return [...found.values()].filter(({ sha256, text }) => {
    if (same.has(sha256) || text.trim() === "") return false;
    same.add(sha256);
    return true;
  });
}

/**
 * The instructions of the folders on the way to a file, the outermost first, without those of the project itself. They count
 * only for the files below them, so they are read when somebody works there.
 */
export async function instructionsOnTheWay(source: Source, file: string): Promise<Instruction[]> {
  const parts = file.split("/").slice(0, -1);
  const found: Instruction[] = [];
  for (let count = 1; count <= parts.length; count += 1) {
    found.push(...(await instructionsIn(source, parts.slice(0, count).join("/"))));
  }
  return found;
}

/** What goes into the prompt. A text that does not fit ends at a whole line, and says where the rest is. */
export function instructionText(
  all: readonly Instruction[],
  limit = MOST_INSTRUCTION_BYTES,
): string {
  let left = limit;
  const parts: string[] = [];
  const missing: string[] = [];
  for (const { path, text } of all) {
    const lines = text.trimEnd().split(/\r?\n/);
    const kept: string[] = [];
    for (const line of lines) {
      const size = Buffer.byteLength(line) + 1;
      if (size > left) break;
      left -= size;
      kept.push(line);
    }
    if (kept.length === 0) {
      missing.push(path);
      left = 0;
      continue;
    }
    const isWhole = kept.length === lines.length;
    if (!isWhole) left = 0;
    const rest = isWhole
      ? ""
      : `\n[The rest did not fit: read ${path} from line ${kept.length + 1}.]`;
    parts.push(`## ${path}\n\n${kept.join("\n")}${rest}`);
  }
  if (missing.length > 0)
    parts.push(`[Not shown, read them when you need them: ${missing.join(", ")}]`);
  return parts.join("\n\n");
}

async function take(
  source: Source,
  path: string,
  steps: number,
  found: Map<string, Text>,
): Promise<boolean> {
  const file = await source.text(path);
  if (file === null) return false;
  if (found.has(file.path)) return true;
  if (found.size >= MOST_FILES) {
    source.note(path, `more than ${MOST_FILES} files of instructions name each other`);
    return true;
  }
  found.set(file.path, file);
  for (const named of namedIn(file.text)) {
    if (steps >= MOST_STEPS) {
      source.note(file.path, `${named} was not read: more than ${MOST_STEPS} files in a row`);
      continue;
    }
    if (named.startsWith("~")) {
      source.note(file.path, `${named} lies in the home folder and was not read`);
      continue;
    }
    const folder = file.path.split("/").slice(0, -1).join("/");
    const place = below(folder, named);
    const isThere = await take(source, place, steps + 1, found);
    // A file that was refused has its note already.
    const isTold = source.notes.some(({ path }) => path === place);
    if (!isThere && !isTold && /^\.{0,2}\/|\.md$/.test(named))
      source.note(file.path, `${named} is not there`);
  }
  return true;
}

/** `@path` in the text, but not in code, where it is a part of the language or a name of a package. */
function namedIn(text: string): string[] {
  const words = text
    .replace(/^(```|~~~)[\s\S]*?(?:^\1|$(?![\s\S]))/gm, "")
    .replace(/`[^`\n]*`/g, "");
  const found = [...words.matchAll(/(?:^|\s)@((?:\\ |[^\s\\])+)/g)].map(([, path = ""]) =>
    path.replaceAll("\\ ", " ").replace(/[.,;:!?)]+$/, ""),
  );
  return [...new Set(found.filter((path) => /[./]/.test(path)))];
}
