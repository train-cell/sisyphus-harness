/** What a person reads about several agents on one task. */
import { readPart } from "@harness/orchestrator";
import type { JsonValue } from "@harness/protocol";
import { oneLine, visible } from "@harness/tools/text";
import { shortId } from "../runs.ts";
import type { SecondLook } from "../team/second-look.ts";
import { type Look, wrapped } from "./look.ts";

type Payload = { readonly [name: string]: JsonValue | undefined };
type Tone = "quiet" | "good" | "warn";

/** One line for a change of the board that somebody wants to know, or null. */
export function boardLine(payload: Payload): { readonly text: string; readonly tone: Tone } | null {
  const word = (name: string, most = 200) => {
    const value = payload[name];
    return typeof value === "string" ? oneLine(visible(value), most) : "";
  };
  const id = word("card", 40);
  switch (payload.change) {
    case "take":
      return { text: `${id} is worked on`, tone: "quiet" };
    case "note":
      return { text: `${id} says: ${word("text")}`, tone: "quiet" };
    case "accept":
      return payload.commit === null
        ? { text: `${id} is done, and it has changed nothing`, tone: "warn" }
        : { text: `${id} is done, and its work is taken`, tone: "good" };
    case "return":
      return { text: `${id} goes back: ${word("why")}`, tone: "warn" };
    case "give_up":
      return { text: `nobody tries ${id} again: ${word("why")}`, tone: "warn" };
    case "uncertain":
      return { text: `nobody knows how ${id} has ended: ${word("why")}`, tone: "warn" };
    case "alone":
      return { text: `one agent does the rest: ${word("why")}`, tone: "warn" };
    case "step": {
      const part = readPart(word("key"));
      const text =
        part === null
          ? STEPS[word("key")]
          : `an agent of ours reads ${part}, because it came from outside`;
      return text === undefined ? null : { text, tone: "quiet" };
    }
    default:
      return null;
  }
}

/** A helper that works beside the run has begun or has said its word, or null for any other event. */
export function helperLine(
  payload: Payload,
): { readonly text: string; readonly tone: Tone } | null {
  const { phase, change, below, question, why, count } = payload;
  if (phase === "waits_for_helpers")
    return {
      text: `it waits for ${count === 1 ? "its helper" : `${count} helpers`}`,
      tone: "quiet",
    };
  if (typeof below !== "string") return null;
  const name = `helper ${shortId({ run_id: below })}`;
  if (change === "begins")
    return {
      text: `${name} works beside it: ${oneLine(visible(String(question)), 200)}`,
      tone: "quiet",
    };
  return typeof why === "string"
    ? { text: `${name} has no answer: ${oneLine(visible(why), 200)}`, tone: "warn" }
    : { text: `${name} has answered`, tone: "quiet" };
}

const STEPS: Readonly<Record<string, string>> = {
  plan: "a plan is made",
  split: "the task is split into parts",
  work: "the work begins",
  review: "the work is reviewed",
  repair: "the work is corrected",
};

export function secondLookText({ is_good, findings, problem }: SecondLook, look: Look): string {
  if (is_good === null)
    return look.warn(wrapped(`? nobody has judged the change: ${problem}`, look.width));
  if (is_good) return look.good("✓ somebody else has looked at the change and found nothing wrong");
  const lines = findings.map((one) => wrapped(`- ${visible(one)}`, look.width));
  return [look.warn("! somebody else has looked at the change and found this:"), ...lines].join(
    "\n",
  );
}
