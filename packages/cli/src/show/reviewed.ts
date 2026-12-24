/** What the automatic review has decided in the place of a person (plan §6.2), as one line. */
import type { JsonValue } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";

type Payload = { readonly [name: string]: JsonValue | undefined };

export interface ReviewLine {
  readonly tone: "quiet" | "warn";
  readonly text: string;
}

const word = (value: JsonValue | undefined): string =>
  typeof value === "string" ? oneLine(value, 400) : "";

/** Null when the event is none of a review. */
export function reviewLine(payload: Payload): ReviewLine | null {
  if (payload.phase !== "review") return null;
  const [who, what, why] = [word(payload.model), word(payload.summary), word(payload.reason)];
  if (payload.decision === "allow")
    return { tone: "quiet", text: `${who} has allowed this in your place: ${what} (${why})` };
  if (payload.decision === "deny")
    return { tone: "warn", text: `${who} has refused this in your place: ${what} (${why})` };
  return { tone: "quiet", text: `the review leaves this to you: ${what} (${why})` };
}
