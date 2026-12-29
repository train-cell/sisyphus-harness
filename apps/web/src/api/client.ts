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

/**
 * So long the page waits for an answer, longer than the server waits for its kernel. After it nobody knows whether a change was done, and
 * the page says exactly that and looks. A request without an end would keep a button at work for ever.
 */
const ANSWER_MS = 30_000;
/** To compare a big project, or to begin a run, takes more. */
export const LONG_MS = 60_000;

interface Ask {
  readonly signal?: AbortSignal | undefined;
  readonly within?: number;
}

export function get<T>(path: string, ask: Ask = {}): Promise<T> {
  return send<T>(path, {}, ask);
}

/**
 * The token that every request needs beside the cookie. The server gives it once, when somebody signs in. It is kept where only pages of exactly this address
 * can read it, so all windows have the one of the last sign-in.
 */
export const TOKEN = "token";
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

export function change<T>(
  method: "POST" | "PUT" | "DELETE",
  path: string,
  body: object = {},
  ask: Ask = {},
): Promise<T> {
  const headers = { "content-type": "application/json" };
  return send<T>(path, { method, headers, body: JSON.stringify(body) }, ask);
}

export async function signIn(code: string): Promise<SessionView> {
  const { csrf_token, ...session } = await change<NewSession>("POST", "/auth/session", { code });
  keep(csrf_token);
  return session;
}

export async function signOut(): Promise<void> {
  await change("DELETE", "/auth/session");
  keep("");
}

export const newCommand = (): string => crypto.randomUUID();

/** The token shows that a request comes from this page, and not from another program that the same browser gave the cookie. */
async function send<T>(
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string },
  { signal, within = ANSWER_MS }: Ask,
): Promise<T> {
  // Also while the answer is read: it can stop in the middle.
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(), within);
  try {
    const response = await fetch(`${API}${path}`, {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      ...options,
      headers: { ...options.headers, [CSRF_HEADER]: token() },
      signal: signal === undefined ? late.signal : AbortSignal.any([signal, late.signal]),
    });
    const envelope = (await response.json()) as Envelope<T>;
    if (envelope.ok) return envelope.data;
    throw new ApiFailed(response.status, envelope.error);
  } catch (error) {
    if (error instanceof ApiFailed || signal?.aborted === true) throw error;
    // No answer, one that was cut off on the way, or the one of something else. None of them says what was done.
    throw new Unreachable("the server does not answer");
  } finally {
    clearTimeout(timer);
  }
}
