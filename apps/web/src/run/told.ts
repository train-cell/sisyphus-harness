/** What a screen reader hears by itself: that somebody is asked, how a check went, that the run has ended. Never each word. */
import { useEffect, useRef, useState } from "react";
import type { Followed } from "./data.ts";
import type { Card } from "./decide.ts";
import { plain } from "./text.ts";
import { useWords } from "./words/index.ts";

export function useTold(
  { line, timeline }: Followed,
  end: string | null,
  cards: readonly Card[],
): string {
  const words = useWords();
  const [told, setTold] = useState("");
  const heard = useRef({ questions: new Set<string>(), check: "", end: null as string | null });
  const isNow = line === "live" || line === "ended";
  const check = timeline.checks.at(-1);

  useEffect(() => {
    for (const { question, step } of cards) {
      if (step.at === "settled" || heard.current.questions.has(question.approval_id)) continue;
      heard.current.questions.add(question.approval_id);
      setTold(words.tell.question(plain(question.summary)));
    }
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
    setTold(words.tell.ended(words.states[end] ?? end));
  }, [end, words]);

  return told;
}
