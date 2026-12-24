/**
 * The way of an answer (plan H13 "Review flow"). Nothing is shown as decided before the server has said it. One question takes one answer:
 * a second click does nothing, and the same answer that is sent again has the same number, so it counts once.
 */
import type { Decided, DecisionBody, GivenAnswer, Question, RunView } from "@harness/bff/wire";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiFailed, change, isSignedOut, isUncertain, newCommand } from "./api.ts";
import { useSigned } from "./data.ts";

export type Word = "approve" | "deny";

export type Step =
  | { readonly at: "open"; readonly note: "stale" | "notYet" | null }
  | { readonly at: "sending"; readonly word: Word }
  /** Nobody knows whether the answer has arrived. */
  | { readonly at: "uncertain"; readonly word: Word }
  | { readonly at: "refused"; readonly error: unknown }
  | {
      readonly at: "settled";
      readonly how: "allowed" | "denied" | "expired" | "elsewhere" | "gone";
      readonly answer: GivenAnswer | null;
    };

export interface Card {
  readonly question: Question;
  readonly step: Step;
  /** The person has pressed a button here, so the focus stays here when the buttons go away. */
  readonly isMine: boolean;
}

type Known = RunView["approvals"];

interface Kept {
  readonly question: Question;
  readonly step: Step;
  readonly word: Word | null;
}

const OPEN: Step = { at: "open", note: null };

export interface Deciding {
  readonly cards: readonly Card[];
  readonly decide: (question: Question, word: Word) => Promise<void>;
  /** Asks the server how things stand. */
  readonly look: () => Promise<unknown>;
}

export function useDeciding(known: Known | undefined, look: () => Promise<unknown>): Deciding {
  const session = useSigned();
  const [kept, setKept] = useState<ReadonlyMap<string, Kept>>(new Map());
  const sending = useRef(new Set<string>());
  const commands = useRef(new Map<string, string>());

  // Each look at the record is laid over what this page has seen and done.
  useEffect(() => {
    // When the questions cannot be read, an empty list says nothing about them.
    if (known !== undefined && known.fault === null)
      setKept((before) => merged(before, known, sending.current));
  }, [known]);

  const put = useCallback((id: string, next: Partial<Kept>) => {
    setKept((before) => {
      const old = before.get(id);
      return old === undefined ? before : new Map(before).set(id, { ...old, ...next });
    });
  }, []);

  const decide = useCallback(
    async (question: Question, word: Word) => {
      const { approval_id: id, decision_revision, payload_sha256 } = question;
      if (sending.current.has(id)) return;
      sending.current.add(id);
      put(id, { word, step: { at: "sending", word } });
      const key = [id, word, decision_revision, payload_sha256].join(" ");
      const command_id = commands.current.get(key) ?? newCommand();
      commands.current.set(key, command_id);
      const body: DecisionBody = {
        command_id,
        expected_revision: decision_revision,
        payload_sha256,
      };
      let step: Step;
      try {
        await change<Decided>(
          "POST",
          `/approvals/${encodeURIComponent(id)}/${word}`,
          session,
          body,
        );
        step = { at: "settled", how: word === "approve" ? "allowed" : "denied", answer: null };
      } catch (error) {
        step = stepAfter(error, word);
      }
      sending.current.delete(id);
      put(id, { step });
      await look();
    },
    [look, put, session],
  );

  const cards = [...kept.values()].map(({ question, step, word }) => ({
    question,
    step,
    isMine: word !== null,
  }));
  return { cards, decide, look };
}

function stepAfter(error: unknown, word: Word): Step {
  if (isUncertain(error)) return { at: "uncertain", word };
  const code = error instanceof ApiFailed ? error.code : "";
  if (code === "ERR_STALE_BASE") return { at: "open", note: "stale" };
  // Somebody else was first, or it was too late. The next look says which of them.
  if (/^ERR_(?:NOT_OPEN|COMMAND_CONFLICT|APPROVAL_EXPIRED)$/.test(code)) return OPEN;
  if (isSignedOut(error)) return OPEN;
  return { at: "refused", error };
}

function merged(
  before: ReadonlyMap<string, Kept>,
  { questions, answers, now }: Known,
  sending: ReadonlySet<string>,
): ReadonlyMap<string, Kept> {
  const next = new Map(before);
  const open = new Map(questions.map((question) => [question.approval_id, question]));
  for (const [id, one] of before) {
    if (open.has(id) || sending.has(id) || one.step.at === "settled") continue;
    next.set(id, {
      ...one,
      step: settledBy(
        answers.find((answer) => answer.approval_id === id),
        one,
        now,
      ),
    });
  }
  for (const [id, question] of open) {
    const old = before.get(id);
    if (old === undefined) next.set(id, { question, step: OPEN, word: null });
    else if (old.step.at === "uncertain")
      next.set(id, { ...old, question, step: { at: "open", note: "notYet" } });
    else if (old.step.at !== "settled") next.set(id, { ...old, question });
  }
  return next;
}

function settledBy(
  answer: GivenAnswer | undefined,
  { question, step, word }: Kept,
  now: string,
): Step {
  const settled = (how: Extract<Step, { at: "settled" }>["how"]): Step => ({
    at: "settled",
    how,
    answer: answer ?? null,
  });
  if (answer === undefined || answer.status === "expired") {
    const isTooOld = Date.parse(question.expires_at_utc) <= Date.parse(now);
    return settled(isTooOld || answer !== undefined ? "expired" : "gone");
  }
  const own = word === "approve" ? "approved" : "denied";
  // The answer of this page has arrived after all, and only the word about it was lost.
  if (step.at === "uncertain" && answer.surface === "studio" && answer.status === own)
    return settled(word === "approve" ? "allowed" : "denied");
  return settled("elsewhere");
}
