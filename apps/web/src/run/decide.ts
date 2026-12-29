/**
 * The way of an answer (plan H13 "Review flow"). Nothing is shown as decided before the server has said it. One question takes one answer:
 * a second click does nothing, and the same answer that is sent again has the same number, so it counts once.
 */
import type {
  AlwaysBody,
  Decided,
  DecisionBody,
  GivenAnswer,
  Question,
  RunView,
} from "@harness/bff/wire";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiFailed, change, isSignedOut, isUncertain, newCommand } from "../api/client.ts";

/** `always`: a yes to this one and to all commands like it, by a rule that the person has read. */
type Word = "approve" | "deny" | "always";

export type Step =
  | { readonly at: "open"; readonly note: "stale" | "notYet" | null }
  | { readonly at: "sending"; readonly word: Word }
  /** Nobody knows whether the answer has arrived. */
  | { readonly at: "uncertain"; readonly word: Word }
  | { readonly at: "refused"; readonly error: unknown }
  | {
      readonly at: "settled";
      readonly how: "allowed" | "forGood" | "denied" | "expired" | "elsewhere" | "gone";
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
const HOW = { approve: "allowed", deny: "denied", always: "forGood" } as const;

export interface Deciding {
  readonly cards: readonly Card[];
  /**
   * One answer to a question, or to all that came together (D291). Each goes to the server with the revision and the digest that the page has shown.
   * `rule`: the digest of the rule, for `always`. It goes with the first, and the others get their yes only when it counts.
   */
  readonly decideAll: (questions: readonly Question[], word: Word, rule?: string) => Promise<void>;
  /** Asks the server how things stand. */
  readonly look: () => Promise<unknown>;
}

export function useDeciding(known: Known | undefined, look: () => Promise<unknown>): Deciding {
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
    async (question: Question, word: Word, rule?: string): Promise<boolean> => {
      const { approval_id: id, decision_revision, payload_sha256 } = question;
      if (sending.current.has(id)) return false;
      sending.current.add(id);
      put(id, { word, step: { at: "sending", word } });
      const key = [id, word, decision_revision, payload_sha256, rule ?? ""].join(" ");
      const command_id = commands.current.get(key) ?? newCommand();
      commands.current.set(key, command_id);
      const body: DecisionBody | AlwaysBody = {
        command_id,
        expected_revision: decision_revision,
        payload_sha256,
        ...(rule === undefined ? {} : { rule_sha256: rule }),
      };
      let step: Step;
      try {
        await change<Decided>("POST", `/approvals/${encodeURIComponent(id)}/${word}`, body);
        step = { at: "settled", how: HOW[word], answer: null };
      } catch (error) {
        step = stepAfter(error, word);
      }
      sending.current.delete(id);
      put(id, { step });
      await look();
      return step.at === "settled";
    },
    [look, put],
  );
  const decideAll = useCallback(
    async ([first, ...others]: readonly Question[], word: Word, rule?: string) => {
      if (first === undefined) return;
      const said = decide(first, word, rule);
      if (word === "always" && !(await said)) return;
      const same = word === "always" ? "approve" : word;
      await Promise.all([said, ...others.map((one) => decide(one, same))]);
    },
    [decide],
  );

  const cards = [...kept.values()].map(({ question, step, word }) => ({
    question,
    step,
    isMine: word !== null,
  }));
  return { cards, decideAll, look };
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
  const own = word === "deny" ? "denied" : "approved";
  // The answer of this page has arrived after all, and only the word about it was lost.
  if (step.at === "uncertain" && answer.surface === "studio" && answer.status === own)
    return settled(HOW[word ?? "approve"]);
  return settled("elsewhere");
}

/** The cards as the person answers them: those that came together are one. */
export function groupsOf(cards: readonly Card[]): (readonly [Card, ...Card[]])[] {
  const groups = new Map<string, [Card, ...Card[]]>();
  for (const card of cards) {
    const { approval_id, together } = card.question;
    const mark = together ?? approval_id;
    const group = groups.get(mark);
    if (group === undefined) groups.set(mark, [card]);
    else group.push(card);
  }
  return [...groups.values()];
}
