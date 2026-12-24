/** How the page talks to its server: one envelope for every answer, and errors that say whether it helps to try again. */
import {
  API,
  type ApiFailure,
  CSRF_HEADER,
  type Envelope,
  type Retry,
  type SessionView,
} from "@harness/bff/wire";

export class ApiFailed extends Error {
  readonly status: number;
  readonly code: string;
  readonly retry: Retry;

  constructor(status: number, { code, message, retry }: ApiFailure) {
    super(message);
    this.status = status;
    this.code = code;
    this.retry = retry;
  }
}

/** No answer came. For a change that means that nobody knows whether it was done. */
export class Unreachable extends Error {
  readonly code = "ERR_UNREACHABLE";
}

export const isSignedOut = (error: unknown): boolean =>
  error instanceof ApiFailed && error.status === 401;
/** The page must look at how things stand before it says or does anything more. */
export const isUncertain = (error: unknown): boolean =>
  error instanceof Unreachable || (error instanceof ApiFailed && error.retry === "after_reconcile");

export async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  return send<T>(path, signal === undefined ? {} : { signal });
}

/** A change. The token shows that it comes from this page and not from another one in the same browser. */
export function change<T>(
  method: "POST" | "DELETE",
  path: string,
  { csrf_token }: Pick<SessionView, "csrf_token">,
  body: object = {},
): Promise<T> {
  return send<T>(path, {
    method,
    headers: { "content-type": "application/json", [CSRF_HEADER]: csrf_token },
    body: JSON.stringify(body),
  });
}

export const signIn = (code: string): Promise<SessionView> =>
  send<SessionView>("/auth/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });

export const newCommand = (): string => crypto.randomUUID();

async function send<T>(path: string, options: RequestInit): Promise<T> {
  const response = await reach(path, options);
  return dataOf<T>(response);
}

export async function reach(path: string, options: RequestInit): Promise<Response> {
  try {
    return await fetch(`${API}${path}`, {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      ...options,
    });
  } catch (error) {
    if (options.signal?.aborted === true) throw error;
    throw new Unreachable("the server does not answer");
  }
}

export async function dataOf<T>(response: Response): Promise<T> {
  let envelope: Envelope<T>;
  try {
    envelope = (await response.json()) as Envelope<T>;
  } catch {
    // Cut off on the way, or the answer of something else. Both say nothing about what was done.
    throw new Unreachable("the answer of the server cannot be read");
  }
  if (envelope.ok) return envelope.data;
  throw new ApiFailed(response.status, envelope.error);
}
