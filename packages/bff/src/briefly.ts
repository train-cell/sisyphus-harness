/**
 * One answer for whoever asks within `ms` (plan §15 "one subscription per host": the server keeps the last answer for two seconds). A
 * question that is on its way is shared however long it takes, so five pages that look at once make one question, also when the kernel is slow.
 * A question that failed is not kept, and the next one asks again.
 */
export function briefly<Ask, Answer>(
  ms: number,
  ask: (asker: Ask) => Promise<Answer>,
  now: () => number = Date.now,
): (asker: Ask) => Promise<Answer> {
  /** `at` is when the answer came. Null: it is on its way. */
  let last: { at: number | null; readonly answer: Promise<Answer> } | null = null;
  return (asker) => {
    if (last !== null && (last.at === null || Math.abs(now() - last.at) < ms)) return last.answer;
    const own: { at: number | null; readonly answer: Promise<Answer> } = {
      at: null,
      answer: ask(asker),
    };
    last = own;
    own.answer.then(
      () => {
        own.at = now();
      },
      // The caller gets the failure from `answer` itself; only the keeping of it ends here.
      () => {
        if (last === own) last = null;
      },
    );
    return own.answer;
  };
}
