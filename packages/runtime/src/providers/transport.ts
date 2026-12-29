/**
 * The one way out to a provider. The vendor SDKs read a dozen environment variables, and some of them end up in a
 * request: extra headers, an organization, a base URL, a key. So the SDKs get no key and none of their headers is
 * sent. This `fetch` writes every header itself, sends only to the configured endpoint, and asks the broker for the key.
 */
import { BRAND } from "@harness/protocol";
import { RuntimeError } from "../errors.ts";
import type { CredentialBroker } from "./credentials.ts";
import { isLoopback, thisComputer, WRITE_IT_SO } from "./this-computer.ts";

export type FetchFunction = typeof globalThis.fetch;

/** Given to the SDKs, which refuse to work without a key. It is never sent. */
export const NO_KEY = "no-key";

/** A request for somebody who has the key and the address: a path below the address, and the body as text. */
export interface Carried {
  readonly path: string;
  /** Null for a list of models. */
  readonly body: string | null;
  /** The name of the reservation that pays for it. */
  readonly chargeId: string;
  readonly signal: AbortSignal | undefined;
  /** The name of the key that goes with it. Absent: the first one of the provider, or none when it wants none. */
  readonly key?: string;
}

export type Carrier = (request: Carried) => Promise<Response>;

/** A request that this process has sent itself. */
export interface SentRequest {
  /** Exactly the text that the server has got. */
  readonly body: string;
  /** The name of the reservation that was made for it. */
  readonly chargeId: string;
  /** The beginning of the answer when the server has refused the request, and null as long as it has not. */
  readonly refusal: string | null;
}

/** So much of a refusal is read for its reason. */
const MOST_OF_REFUSAL = 4 << 10;

/** `fetch` for one endpoint. Each request says which reservation pays for it. */
export type PaidFetch = (
  input: Parameters<FetchFunction>[0],
  init: Parameters<FetchFunction>[1],
  chargeId: string | null,
  key?: string,
) => Promise<Response>;

export interface TransportOptions {
  readonly providerId: string;
  readonly baseUrl: string;
  /** Headers of the dialect, for example its version. Fixed text, never a secret. */
  readonly dialectHeaders: Readonly<Record<string, string>>;
  readonly broker?: CredentialBroker;
  /** Takes every request in the place of `fetch`. Then this process has no key, no header and no connection to the provider. */
  readonly carrier?: Carrier;
  /** Hears of each request that went out without a carrier. It never fails, and the request does not wait for it. */
  readonly onSent?: (sent: SentRequest) => Promise<void>;
  /** The real fetch, or one that a test watches. */
  readonly fetch?: FetchFunction;
}

/** The endpoint as a URL. Plain HTTP is only for this computer, and a URL never holds a password. */
export function endpointUrl(baseUrl: string): URL {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new RuntimeError("ERR_ENDPOINT", "the base URL of the provider is not a URL");
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new RuntimeError("ERR_ENDPOINT", "a base URL has no user, no query and no fragment");
  }
  if (thisComputer(url.hostname) === "other") throw new RuntimeError("ERR_ENDPOINT", WRITE_IT_SO);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname))) {
    throw new RuntimeError("ERR_ENDPOINT", "an endpoint outside this computer needs https");
  }
  return url;
}

export function guardedFetch(options: TransportOptions): PaidFetch {
  const base = endpointUrl(options.baseUrl);
  const folder = base.pathname.endsWith("/") ? base.pathname : `${base.pathname}/`;
  const send = options.fetch ?? globalThis.fetch;
  return async (input, init, chargeId, key) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== base.origin || !url.pathname.startsWith(folder)) {
      throw new RuntimeError("ERR_ENDPOINT", "a request left the configured endpoint");
    }
    if (options.carrier !== undefined) {
      const body = init?.body ?? null;
      // The SDK of Anthropic adds this for its own list of trials. Without the header that names one, which is never sent, it says nothing.
      const isPlain = url.search === "" || url.search === "?beta=true";
      if (!isPlain || (body !== null && typeof body !== "string"))
        throw new RuntimeError("ERR_ENDPOINT", "this request cannot go through the kernel");
      if (chargeId === null)
        throw new RuntimeError("ERR_NOT_RESERVED", "no budget was taken for this request");
      const path = url.pathname.slice(folder.length);
      return options.carrier({
        ...{ path, body, chargeId, signal: init?.signal ?? undefined },
        ...(key === undefined ? {} : { key }),
      });
    }
    const headers = new Headers({
      accept: "application/json",
      "user-agent": BRAND.command,
      ...options.dialectHeaders,
    });
    if (init?.body !== undefined && init.body !== null) {
      headers.set("content-type", "application/json");
    }
    const credential =
      (await options.broker?.credentialFor({
        providerId: options.providerId,
        origin: base.origin,
      })) ?? null;
    if (credential !== null) {
      const value = credential.secret.reveal();
      if (credential.scheme === "bearer") headers.set("authorization", `Bearer ${value}`);
      else headers.set("x-api-key", value);
    } else if (!isLoopback(base.hostname)) {
      throw new RuntimeError(
        "ERR_CREDENTIAL_MISSING",
        `there is no credential for the provider ${options.providerId}`,
      );
    }
    const answering = send(url, {
      method: init?.method ?? "GET",
      headers,
      body: init?.body ?? null,
      signal: init?.signal ?? null,
      // A redirect would carry the conversation, and with some clients the key, to another address.
      redirect: "error",
    });
    const { onSent } = options;
    const body = init?.body;
    if (onSent === undefined || chargeId === null || typeof body !== "string") return answering;
    // While the server works on it. It is over before the answer is read, because the settlement comes after that.
    const [response] = await Promise.all([answering, onSent({ body, chargeId, refusal: null })]);
    if (response.status >= 400 && response.status < 500)
      await onSent({ body, chargeId, refusal: await beginningOf(response.clone()) });
    return response;
  };
}

async function beginningOf({ body }: Response): Promise<string> {
  const pieces: Uint8Array[] = [];
  let bytes = 0;
  const reader = body?.getReader();
  try {
    while (reader !== undefined && bytes < MOST_OF_REFUSAL) {
      const { done, value } = await reader.read();
      if (done) break;
      pieces.push(value);
      bytes += value.byteLength;
    }
  } catch {
    // intentionally ignored: whoever reads the other copy of the answer hears of the break
  }
  // intentionally ignored: this copy is not needed any more
  reader?.cancel().catch(() => undefined);
  return Buffer.concat(pieces).subarray(0, MOST_OF_REFUSAL).toString("utf8");
}
