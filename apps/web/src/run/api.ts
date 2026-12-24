/** How the page talks to its server: one envelope for every answer, and errors that say whether it helps to try again. */
import {
  API,
  type ApiFailure,
  CSRF_HEADER,
  type Envelope,
  type NewSession,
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

/**
 * The token that every request needs beside the cookie. The server gives it once, when somebody signs in. It is kept where only pages of exactly this address
 * can read it, so all windows have the one of the last sign-in.
 */
const TOKEN = "token";
let atHand = "";

function keep(token: string): void {
  atHand = token;
  try {
    localStorage.setItem(TOKEN, token);
  } catch {
    // intentionally ignored: this window has the token at hand, and another one asks for a code
  }
}

export function token(): string {
  try {
    return localStorage.getItem(TOKEN) ?? atHand;
  } catch {
    // intentionally ignored: a browser that keeps nothing still has what this window knows
    return atHand;
  }
}

export function change<T>(method: "POST" | "DELETE", path: string, body: object = {}): Promise<T> {
  return send<T>(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function signIn(code: string): Promise<SessionView> {
  const { csrf_token, ...session } = await send<NewSession>("/auth/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  keep(csrf_token);
  return session;
}

export async function signOut(): Promise<void> {
  await change("DELETE", "/auth/session");
  keep("");
}

export const newCommand = (): string => crypto.randomUUID();

async function send<T>(path: string, options: RequestInit): Promise<T> {
  const response = await reach(path, options);
  return dataOf<T>(response);
}

/** The token shows that a request comes from this page, and not from another program that the same browser gave the cookie. */
export async function reach(path: string, options: RequestInit): Promise<Response> {
  const headers = new Headers(options.headers);
  headers.set(CSRF_HEADER, token());
  try {
    return await fetch(`${API}${path}`, {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      ...options,
      headers,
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
