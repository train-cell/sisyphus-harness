/**
 * One answer for whoever asks within `ms` (plan §15 "one subscription per host": the server keeps the last answer for two seconds). A
 * question that is on its way is shared, so five pages that look at once make one question. A question that failed is not kept, and the
 * next one asks again.
 */
export function briefly<Ask, Answer>(
  ms: number,
  ask: (asker: Ask) => Promise<Answer>,
  now: () => number = Date.now,
): (asker: Ask) => Promise<Answer> {
  let last: { readonly at: number; readonly answer: Promise<Answer> } | null = null;
  return (asker) => {
    if (last !== null && Math.abs(now() - last.at) < ms) return last.answer;
    const answer = ask(asker);
    last = { at: now(), answer };
    // The caller gets the failure from `answer` itself; only the keeping of it ends here.
    answer.catch(() => {
      if (last?.answer === answer) last = null;
    });
    return answer;
  };
}
