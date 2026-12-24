/**
 * Every change has an ID that the page has chosen. The same one a second time gets the answer of the first time, also while the first one
 * is still on its way. So a double click, or a request that the browser sends again, does one thing.
 */
import { canonicalSha256, type JsonValue } from "@harness/protocol";
import { ApiError, apiErrorOf } from "./errors.ts";
import type { Session } from "./sessions.ts";

const MOST = 1_000;

/**
 * What a command does when it is sent again after a failure that says nothing about what was done. `asks`: the act looks first at how things
 * stand, and the kernel knows the number of the command, so it is tried again. `stays`: it could be done twice, so the failure is the answer.
 */
type Again = "asks" | "stays";

export class Commands {
  readonly #known = new Map<
    string,
    { readonly digest: string; readonly answer: Promise<unknown> }
  >();

  /** `content` says what the command does. The same ID with another content is refused. */
  once<T>(
    session: Session,
    id: string,
    content: JsonValue,
    again: Again,
    act: () => Promise<T>,
  ): Promise<T> {
    const key = `${session.id}/${id}`;
    const digest = canonicalSha256(content);
    const known = this.#known.get(key);
    if (known !== undefined) {
      if (known.digest === digest) return known.answer as Promise<T>;
      throw new ApiError(
        409,
        "ERR_COMMAND_CONFLICT",
        "this command ID was used for something else",
      );
    }
    const answer = act();
    this.#known.set(key, { digest, answer });
    // What was refused did nothing, so the same command may be tried again. After any other failure nobody knows.
    answer.catch((error: unknown) => {
      const { status, retry } = apiErrorOf(error);
      if (again === "asks" || retry === "safe" || status < 500) this.#known.delete(key);
    });
    const [oldest] = this.#known.keys();
    if (this.#known.size > MOST && oldest !== undefined) this.#known.delete(oldest);
    return answer;
  }
}
