/** One person sits here and several agents ask. They hear one question after the other, and each says whose it is. */
import type { Asked, Sitting } from "../work/approver.ts";

export interface SharedSitting extends Sitting {
  /** The same person, for the agent with this title. */
  of(title: string): Sitting;
}

export function inTurn(sitting: Sitting | null): SharedSitting | null {
  if (sitting === null) return null;
  let last: Promise<unknown> = Promise.resolve();
  const ask = (text: string, signal: AbortSignal, about: Asked): Promise<boolean | null> => {
    // While it waited, somebody at another surface may have answered it, or its agent has ended.
    const mine = last.then(() => (signal.aborted ? null : sitting.ask(text, signal, about)));
    last = mine.catch(() => undefined); // intentionally ignored: `mine` reports it to its caller
    return mine;
  };
  // Whether a yes counts is the same for everybody who asks here.
  const { through } = sitting;
  const from = through === undefined ? {} : { through };
  return {
    ...from,
    ask,
    of: (title) => ({
      ...from,
      ask: (text, signal, { question, kept }) => {
        const reason = `${title}: ${question.reason}`;
        return ask(`${title}\n${text}`, signal, { question: { ...question, reason }, kept });
      },
    }),
  };
}
