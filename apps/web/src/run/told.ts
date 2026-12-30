/** What a screen reader hears by itself: that somebody is asked, how a check went, that the run has ended. Never each word. */
import { useEffect, useRef, useState } from "react";
import { plain } from "../ui/text.ts";
import { useWords } from "../words/index.ts";
import type { Followed } from "./data.ts";
import type { Card } from "./decide.ts";
import type { Checked } from "./timeline.ts";

export function useTold(
  line: Followed["line"],
  /** The newest check that is not for the person to decide. */
  check: Checked | undefined,
  /** The words for the end of the run, or null before it. */
  end: string | null,
  cards: readonly Card[],
): string {
  const words = useWords();
  const [told, setTold] = useState("");
  const heard = useRef({ questions: new Set<string>(), check: "", end: null as string | null });
  const isNow = line === "live" || line === "ended";

  useEffect(() => {
    const fresh = cards.filter(
      ({ question, step }) =>
        step.at !== "settled" && !heard.current.questions.has(question.approval_id),
    );
    for (const { question } of fresh) heard.current.questions.add(question.approval_id);
    const [first, second] = fresh;
    if (first === undefined) return;
    const { summary } = first.question;
    setTold(
      second === undefined
        ? words.tell.question(plain(words.askedAbout(summary)))
        : words.question.many(fresh.length),
    );
  }, [cards, words]);

  useEffect(() => {
    if (!isNow || check === undefined || heard.current.check === check.id) return;
    heard.current.check = check.id;
    const outcomes: Readonly<Record<string, string>> = {
      passed: words.checks.passed,
      failed: words.checks.failed,
      skipped: words.checks.skipped,
      missing: words.checks.missing,
    };
    setTold(words.tell.check(check.name, outcomes[check.outcome] ?? check.outcome));
  }, [check, isNow, words]);

  useEffect(() => {
    if (end === null || heard.current.end === end) return;
    heard.current.end = end;
    setTold(words.tell.ended(end));
  }, [end, words]);

  return told;
}
