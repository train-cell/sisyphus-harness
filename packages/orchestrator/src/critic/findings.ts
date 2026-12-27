/**
 * What somebody has found in a change that no task of the harness has made: each finding with its place, so that a person and a program can go
 * there. It is said in one line of JSON at the end, as a verdict is, and whatever cannot be read is no answer.
 */
import { visible } from "@harness/tools";

export const SEVERITIES = ["high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];

export interface Finding {
  readonly file: string;
  readonly line: number;
  readonly severity: Severity;
  /** What is wrong. */
  readonly what: string;
  /** What happens because of it. */
  readonly effect: string;
  /** What to do about it. */
  readonly repair: string;
}

export const FINDINGS_FORM = `End your answer with one line of JSON and nothing after it: {"findings": [{"file": "src/a.ts", "line": 12, "severity": "high", "what": "what is wrong", "effect": "what happens because of it", "repair": "what to do about it"}]}. line is the line of the file as it is now. severity is high (it does harm, or does not do what it says), medium (it goes wrong in a case that will come) or low. When you have found nothing: {"findings": []}. Name only what you have seen in the change or in the files, never what might be.`;

const MOST_FINDINGS = 50;
const MOST_LETTERS = 1_000;

/** Null when the answer has none in this form. A finding that lacks a part is no finding, and is not counted as one. */
export function findingsIn(answer: string): readonly Finding[] | null {
  for (const line of answer.trimEnd().split("\n").reverse()) {
    const found = /\{.*\}/.exec(line)?.[0];
    if (found === undefined) continue;
    let value: unknown;
    try {
      value = JSON.parse(found);
    } catch {
      // intentionally ignored: some other line can have the findings
      continue;
    }
    const { findings } = (value ?? {}) as { findings?: unknown };
    if (!Array.isArray(findings)) continue;
    const read = findings.slice(0, MOST_FINDINGS).flatMap((one) => findingOf(one) ?? []);
    // Whoever says that something is wrong and cannot be understood has not said that nothing is.
    return read.length === 0 && findings.length > 0 ? null : read;
  }
  return null;
}

function findingOf(value: unknown): Finding | null {
  if (typeof value !== "object" || value === null) return null;
  const { file, line, severity, what, effect, repair } = value as Record<string, unknown>;
  const known = SEVERITIES.find((one) => one === severity);
  if (typeof file !== "string" || !Number.isSafeInteger(line) || known === undefined) return null;
  const said = textOf(what);
  if (said === "") return null;
  return {
    ...{ file: visible(file).replace(/^\.\//, ""), line: Number(line), severity: known },
    ...{ what: said, effect: textOf(effect), repair: textOf(repair) },
  };
}

const textOf = (value: unknown): string =>
  typeof value === "string"
    ? visible(value).replace(/\s+/g, " ").trim().slice(0, MOST_LETTERS)
    : "";

/** The lines that a change shows, by file: the new side of each piece, and the old side of a file that is gone. */
export type Shown = ReadonlyMap<string, readonly (readonly [from: number, to: number])[]>;

/** Reads what git shows with `--no-renames`. `names` are the files of the change, so that a line of a text is never taken for a head. */
export function shownIn(patch: string, names: readonly string[]): Shown {
  const known = new Set(names);
  const shown = new Map<string, [number, number][]>();
  let file: string | null = null;
  let [oldLeft, newLeft, isGone] = [0, 0, false];
  for (const line of patch.split("\n")) {
    if (oldLeft > 0 || newLeft > 0) {
      // Inside of a piece every line belongs to its text, whatever it says.
      if (line.startsWith("-")) oldLeft -= 1;
      else if (line.startsWith("+")) newLeft -= 1;
      else if (!line.startsWith("\\")) [oldLeft, newLeft] = [oldLeft - 1, newLeft - 1];
      continue;
    }
    if (line.startsWith("diff --git ")) [file, isGone] = [null, false];
    else if (line.startsWith("--- ")) file = nameIn(line.slice(4), known);
    else if (line.startsWith("+++ ")) {
      isGone = line === "+++ /dev/null";
      file = isGone ? file : nameIn(line.slice(4), known);
    } else {
      const head = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (head === null) continue;
      const [oldFrom, newFrom] = [Number(head[1]), Number(head[3])];
      [oldLeft, newLeft] = [Number(head[2] ?? 1), Number(head[4] ?? 1)];
      if (file === null) continue;
      const [from, count] = isGone ? [oldFrom, oldLeft] : [newFrom, newLeft];
      // Where lines have only gone away, the ones around the place are meant.
      const piece: [number, number] = [Math.max(1, from), Math.max(1, from + count - 1)];
      shown.set(file, [...(shown.get(file) ?? []), piece]);
    }
  }
  return shown;
}

/** `a/src/x.ts`, or in quotes when a sign in it is special, and with a tab at the end when it has a blank. */
function nameIn(text: string, known: ReadonlySet<string>): string | null {
  const plain = text
    .replace(/\t$/, "")
    .replace(/^"(.*)"$/, "$1")
    .replace(/^[ab]\//, "");
  return known.has(plain) ? plain : null;
}
