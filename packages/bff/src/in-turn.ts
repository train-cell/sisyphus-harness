/** Work that waits for its turn, and work of which a session has one at a time. */
import { ApiError } from "./errors.ts";
import type { Session } from "./sessions.ts";

/** Acts that look first and change then, one after the other, so that nobody else of this server changes anything in between. */
export class InTurn {
  #last: Promise<unknown> = Promise.resolve();

  run<T>(act: () => Promise<T>): Promise<T> {
    const mine = this.#last.then(act);
    this.#last = mine.catch(() => undefined); // intentionally ignored: `mine` gives the failure to its caller
    return mine;
  }
}

/** This computer works for one wish of a session at a time. A second one is refused and may come again. */
export async function oneAtOnce<T>(
  busy: WeakSet<Session>,
  session: Session,
  what: string,
  work: () => Promise<T>,
): Promise<T> {
  if (busy.has(session))
    throw new ApiError(429, "ERR_TOO_MANY", `${what}. Wait until it is done`, "safe");
  busy.add(session);
  try {
    return await work();
  } finally {
    busy.delete(session);
  }
}
