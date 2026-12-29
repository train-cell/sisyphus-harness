/**
 * How the phone talks to its server. The token that every request needs beside the cookie is kept in this tab only (sessionStorage), not in
 * the address and not in the storage that every tab shares. A refusal with 401 means that the device was withdrawn or its session ended, so
 * the page forgets its token and says so.
 */
import { API, type ApiFailure, CSRF_HEADER, type Envelope, type Retry } from "@harness/bff/wire";
import { forgetBegun } from "../ui/begun.ts";

export class PhoneFailed extends Error {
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

/** No answer came. For a change that means nobody knows whether it was done. */
export class Unreachable extends Error {
  readonly code = "ERR_UNREACHABLE";
}

export const isWithdrawn = (error: unknown): boolean =>
  error instanceof PhoneFailed && error.status === 401;

/**
 * Whether the server has refused a change before it did anything. After every other failure nobody knows: it can come when the act is done
 * already. The server keeps its commands by the same rule.
 */
export const didNothing = (error: unknown): boolean =>
  error instanceof PhoneFailed &&
  error.retry !== "after_reconcile" &&
  (error.status < 500 || error.status === 501 || error.retry === "safe");

/** A request that waits longer than the server waits for its kernel gives up, and then nobody knows what was done. */
const ANSWER_MS = 30_000;
/** The words of a minute of sound take this computer longer than any other answer. */
export const HEAR_MS = 180_000;

const KEY = "phone.token";
let atHand = "";

export function keepToken(token: string): void {
  atHand = token;
  try {
    sessionStorage.setItem(KEY, token);
  } catch {
    // intentionally ignored: this page keeps the token in memory while it is open
  }
}

export function tokenNow(): string {
  try {
    return sessionStorage.getItem(KEY) ?? atHand;
  } catch {
    // intentionally ignored: a browser that keeps nothing still has what this page knows
    return atHand;
  }
}

export async function call<T>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: object,
  signal?: AbortSignal,
  ms = ANSWER_MS,
): Promise<T> {
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(), ms);
  const headers: Record<string, string> = {};
  const token = tokenNow();
  if (token !== "") headers[CSRF_HEADER] = token;
  let payload: string | undefined;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  try {
    const response = await fetch(`${API}${path}`, {
      method,
      headers,
      ...(payload === undefined ? {} : { body: payload }),
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: signal === undefined ? late.signal : AbortSignal.any([signal, late.signal]),
    });
    const envelope = (await response.json()) as Envelope<T>;
    if (envelope.ok) return envelope.data;
    // A late no to whoever has left since is none to the one who is here now, and must not sign them out.
    if (response.status === 401 && token !== tokenNow())
      throw new Unreachable("the answer is for a session that has ended");
    throw new PhoneFailed(response.status, envelope.error);
  } catch (error) {
    if (error instanceof PhoneFailed || signal?.aborted === true) throw error;
    throw new Unreachable("the server does not answer");
  } finally {
    clearTimeout(timer);
  }
}

/** The sign-in of a paired phone ends when the server says so: the page forgets the token, so a reload does not try it again. */
export function forget(): void {
  forgetBegun();
  atHand = "";
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // intentionally ignored: a browser that keeps nothing has nothing to forget
  }
}

/** A short random ID for one change. The same ID is sent again only for the same change, so a repeat cannot be done twice. */
export const newCommand = (): string => crypto.randomUUID();
