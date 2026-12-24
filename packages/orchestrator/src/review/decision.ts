/** What a review has said. It is exactly one decision in one form, and whatever else a model writes is none. */
import { parseStrict } from "@harness/protocol";
import { oneLine } from "@harness/tools";

export interface ReviewDecision {
  /** `ask`: a person answers. */
  readonly decision: "allow" | "ask" | "deny";
  /** One sentence for the person. */
  readonly reason: string;
}

const DECISIONS: readonly unknown[] = ["allow", "ask", "deny"];
const MOST_LETTERS = 400;
/** Many models put a fence around their JSON, whatever they are told. */
const FENCE = /^```(?:json)?\n([^`]*)\n```$/;

/** Null when the answer is no decision: other words beside it, two of them, a name twice or missing, or no reason. */
export function decisionIn(answer: string): ReviewDecision | null {
  const text = answer.trim();
  let value: unknown;
  try {
    value = parseStrict(FENCE.exec(text)?.[1] ?? text);
  } catch {
    // intentionally ignored: what cannot be read is no decision, and then a person is asked
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { decision, reason, ...more } = value as { readonly [name: string]: unknown };
  if (!DECISIONS.includes(decision) || typeof reason !== "string") return null;
  const said = oneLine(reason, MOST_LETTERS);
  if (said === "" || Object.keys(more).length > 0) return null;
  return { decision: decision as ReviewDecision["decision"], reason: said };
}
