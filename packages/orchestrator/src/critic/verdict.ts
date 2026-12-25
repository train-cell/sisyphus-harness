/** What a reviewer has found. It says it in one line of JSON at the end, and whatever cannot be read is no verdict. */
import { visible } from "@harness/tools";

export interface Verdict {
  readonly isGood: boolean;
  readonly findings: readonly string[];
}

export const VERDICT_FORM = `End your answer with one line of JSON and nothing after it. When the work is right: {"verdict": "good", "findings": []}. When something has to be changed: {"verdict": "repair", "findings": ["what is wrong, where it is, and how it shows"]}. Name only what you have seen in the change or in the files, never what might be.`;

const MOST_FINDINGS = 20;
const MOST_LETTERS = 2_000;

/** Null when the answer has no verdict in this form. */
export function verdictIn(answer: string): Verdict | null {
  for (const line of answer.trimEnd().split("\n").reverse()) {
    const found = /\{.*\}/.exec(line)?.[0];
    if (found === undefined) continue;
    let value: unknown;
    try {
      value = JSON.parse(found);
    } catch {
      // intentionally ignored: some other line can have the verdict
      continue;
    }
    const { verdict, findings } = (value ?? {}) as { verdict?: unknown; findings?: unknown };
    if (verdict !== "good" && verdict !== "repair") continue;
    const said = Array.isArray(findings)
      ? findings
          .filter((one): one is string => typeof one === "string" && one.trim() !== "")
          .slice(0, MOST_FINDINGS)
          .map((one) => visible(one).slice(0, MOST_LETTERS))
      : [];
    // Whoever wants a repair and names nothing has told nobody what to do.
    if (verdict === "repair" && said.length === 0) return null;
    return { isGood: verdict === "good", findings: said };
  }
  return null;
}
