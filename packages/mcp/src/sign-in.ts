/**
 * The sign-in of the person at a server over HTTP (plan M8.2, H4; OAuth 2.1 with PKCE as the MCP specification of 2025-11-25 has it). The
 * library makes the requests. What stands here is what it leaves to us: which addresses may be asked, what the person sees before anything
 * is said to anybody, and that no word of a stranger comes back as ours.
 *
 * The first questions are plain ones: they carry nothing of the person. Then the person sees who would take part and says yes, and from then
 * on only those addresses are asked. The tokens stay in this memory for a moment, on their way to the kernel.
 */
import {
  type AuthorizationServerMetadata,
  completeMcpSignIn,
  discoverOAuthServerInfo,
  listenForLoopbackSignIn,
  type McpOAuthServerStore,
  type McpOAuthState,
  type OAuthClientInformationMixed,
  parseWwwAuthenticate,
  selectResource,
  startMcpSignIn,
  waitForLoopbackSignIn,
} from "@earendil-works/pi-mcp/oauth";
import { isLoopback, thisComputer } from "@harness/runtime";
import { ToolError } from "@harness/tools";
import type { Fetch } from "./http.ts";

/** What a server says about itself is a few short members. */
const MOST_BYTES = 64 << 10;
const ANSWER_MS = 15_000;
const MOST_SCOPES = 50;

export interface SignInOptions {
  /** The name and the address of the server in the settings. */
  readonly server: string;
  readonly url: string;
  /** What the other side calls this program. */
  readonly clientName: string;
  /** For a place that knows this program already, instead of telling it who asks. */
  readonly clientId?: string;
  readonly port?: number;
  readonly scope?: string;
  readonly signal: AbortSignal;
  readonly fetch?: Fetch;
  /** The person sees who takes part. Nothing goes to any of them before the yes. */
  readonly approve: (parties: Parties) => Promise<boolean>;
  /** The page on which the person signs in. */
  readonly show: (address: string) => void;
}

/** Who takes part in a sign-in, by their origins. */
export interface Parties {
  readonly server: string;
  /** Where the person signs in. */
  readonly page: string;
  /** Who gives the tokens. */
  readonly issuer: string;
  readonly scopes: readonly string[];
  /** Whether the place is told of this program first (dynamic client registration). */
  readonly registers: boolean;
}

/** What the kernel keeps (`mcp.sign_in`). */
export interface SignInResult {
  readonly server: string;
  readonly resource: string;
  readonly issuer: string;
  readonly token_endpoint: string;
  readonly client_id: string;
  readonly client_secret?: string;
  readonly secret_in_header?: boolean;
  readonly access_token: string;
  readonly refresh_token?: string;
  readonly expires_in?: number;
  readonly scope?: string;
  readonly audience?: string;
}

const refused = (why: string) => new ToolError("ERR_MCP_SIGN_IN", why);

const isHere = ({ protocol, hostname }: URL): boolean =>
  protocol === "http:" && isLoopback(hostname);

/** An address of the internet names none on this computer: a page there could else reach what listens only here. */
export function mayBeAsked(address: string | URL, server: URL): URL {
  const url = URL.canParse(String(address)) ? new URL(address) : null;
  const isFit =
    url !== null &&
    url.username === "" &&
    url.password === "" &&
    (thisComputer(url.hostname) === null
      ? url.protocol === "https:"
      : thisComputer(server.hostname) !== null && (url.protocol === "https:" || isHere(url)));
  if (!isFit) throw refused("an address of this sign-in is no https address");
  return url;
}

/** Null when the server takes messages without a sign-in. */
export async function signIn(options: SignInOptions): Promise<SignInResult | null> {
  const server = new URL(options.url);
  const door = new Door(server, options.fetch ?? fetch, options.signal);
  try {
    const challenge = await challengeOf(server, door);
    if (challenge === null) return null;
    const { resourceMetadataUrl, scope: asked } = challenge;
    if (resourceMetadataUrl !== undefined && resourceMetadataUrl.origin !== server.origin)
      throw refused("the server sends to another address to say who gives its tokens");
    const found = await discoverOAuthServerInfo(server, {
      ...(resourceMetadataUrl === undefined ? {} : { resourceMetadataUrl }),
      fetch: door.asks,
      signal: options.signal,
    });
    const metadata = checked(found.authorizationServerMetadata, server);
    const audience = selectResource(server, found.resourceMetadata);
    const wanted = options.scope ?? asked ?? found.resourceMetadata?.scopes_supported?.join(" ");
    const scopes = [...new Set(wanted?.split(/\s+/).filter((one) => one !== "") ?? [])];
    if (scopes.length > MOST_SCOPES)
      throw refused("the server wants more rights than anybody reads");
    const registers = options.clientId === undefined;
    if (registers && metadata.registration_endpoint === undefined)
      throw refused(
        "the place that gives the tokens has to know this program first. Register it there, and give its name with --client-id",
      );
    const yes = await options.approve({
      server: server.origin,
      page: new URL(metadata.authorization_endpoint).origin,
      issuer: metadata.issuer,
      ...{ scopes, registers },
    });
    if (!yes) throw refused("not allowed, so nobody was told anything");
    door.onlyTo([metadata.token_endpoint, ...(registers ? [metadata.registration_endpoint] : [])]);
    const store = new OneAttempt({
      serverUrl: String(server),
      // What the person has approved. Nobody is asked again, so nobody can say something else now.
      discovery: { ...found, authorizationServerMetadata: metadata },
    });
    const state = await withTheBrowser(options, { store, door, scope: scopes.join(" ") });
    return resultOf(options, { metadata, state, audience });
  } catch (error) {
    throw inOurWords(error, options.signal);
  }
}

/** Asks as somebody without a token. The answer says who gives one. */
async function challengeOf(server: URL, door: Door) {
  const response = await door.asks(server, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      ...{ jsonrpc: "2.0", id: 1, method: "initialize" },
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "sign-in", version: "1" },
      },
    }),
  });
  if (response.ok) return null;
  if (response.status !== 401)
    throw refused(`the server answers with ${response.status}, and asks for no sign-in`);
  return parseWwwAuthenticate(response.headers.get("www-authenticate"));
}

function checked(
  metadata: AuthorizationServerMetadata | undefined,
  server: URL,
): AuthorizationServerMetadata {
  if (metadata === undefined) throw refused("the server does not say where one signs in");
  const { authorization_endpoint, token_endpoint, registration_endpoint } = metadata;
  for (const address of [authorization_endpoint, token_endpoint, registration_endpoint])
    if (address !== undefined) mayBeAsked(address, server);
  // Without it a program that listens beside the browser could use the code of the person. Whoever does not name it does not have it.
  if (metadata.code_challenge_methods_supported?.includes("S256") !== true)
    throw refused("the place that gives the tokens does not protect the sign-in (PKCE with S256)");
  return metadata;
}

async function withTheBrowser(
  options: SignInOptions,
  { store, door, scope }: { store: OneAttempt; door: Door; scope: string },
): Promise<McpOAuthState> {
  const { clientId, port, clientName, signal, url: serverUrl } = options;
  const settings = {
    ...(clientId === undefined ? { clientRegistration: "dcr" as const } : { clientId }),
    ...(port === undefined ? {} : { callbackPort: port }),
    ...(scope === "" ? {} : { scope }),
  };
  const client = { serverUrl, store, settings, clientName, renderPage: pageOf };
  const { callback, redirectUrl } = await listenForLoopbackSignIn(client);
  try {
    const both = { ...client, redirectUrl, fetch: door.asks, signal };
    const authorization = await startMcpSignIn(both);
    if (authorization.kind !== "redirect") throw refused("the sign-in did not begin");
    options.show(authorization.authorizationUrl);
    const response = await waitForLoopbackSignIn({ callback, authorization, signal }).catch(
      (error: unknown) => {
        // What stands in the answer of the page was written by whoever has sent it.
        const isLate = error instanceof Error && error.message === "OAuth callback timed out";
        throw refused(isLate ? "nobody has signed in within five minutes" : "the page has said no");
      },
    );
    await completeMcpSignIn({ ...both, authorization, response });
    return store.load();
  } finally {
    await callback.close();
  }
}

/** The page in the browser after the sign-in. It says nothing that somebody else has written. */
const pageOf = ({ ok }: { readonly ok: boolean }): string => {
  const [title, words] = ok
    ? ["Signed in", "You can close this page and go back to the terminal."]
    : ["Not signed in", "The terminal says what to do next."];
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><h1>${title}</h1><p>${words}</p></html>`;
};

function resultOf(
  { server, url: resource, clientId }: SignInOptions,
  found: {
    readonly metadata: AuthorizationServerMetadata;
    readonly state: McpOAuthState;
    readonly audience: string | undefined;
  },
): SignInResult {
  const { metadata, state, audience } = found;
  const { tokens, clientInformation: client } = state;
  if (tokens === undefined || tokens.token_type.toLowerCase() !== "bearer")
    throw refused("no token has come that this program can use");
  const { client_id = clientId ?? "", client_secret } = client ?? {};
  return {
    ...{ server, resource, issuer: metadata.issuer, token_endpoint: metadata.token_endpoint },
    client_id,
    ...(client_secret === undefined
      ? {}
      : { client_secret, secret_in_header: isInHeader(client, metadata) }),
    access_token: tokens.access_token,
    ...(tokens.refresh_token === undefined ? {} : { refresh_token: tokens.refresh_token }),
    ...(tokens.expires_in === undefined
      ? {}
      : { expires_in: Math.max(0, Math.floor(tokens.expires_in)) }),
    ...(tokens.scope === undefined || tokens.scope === "" ? {} : { scope: tokens.scope }),
    ...(audience === undefined ? {} : { audience }),
  };
}

/** As the library chooses it for the first token, so that the kernel renews in the same way. */
function isInHeader(
  client: OAuthClientInformationMixed | undefined,
  { token_endpoint_auth_methods_supported: known = [] }: AuthorizationServerMetadata,
): boolean {
  const own =
    client !== undefined && "token_endpoint_auth_method" in client
      ? client.token_endpoint_auth_method
      : undefined;
  if (own !== undefined && (known.length === 0 || known.includes(own)))
    return own === "client_secret_basic";
  return known.length === 0 || known.includes("client_secret_basic");
}

/** Every request of a sign-in goes through here. */
class Door {
  readonly #server: URL;
  readonly #send: Fetch;
  readonly #signal: AbortSignal;
  #only: readonly string[] | null = null;

  constructor(server: URL, send: Fetch, signal: AbortSignal) {
    this.#server = server;
    this.#send = send;
    this.#signal = signal;
  }

  /** From now on only these addresses are asked. */
  onlyTo(addresses: readonly (string | undefined)[]): void {
    this.#only = addresses.flatMap((one) => (one === undefined ? [] : [new URL(one).href]));
  }

  readonly asks: Fetch = async (input, init) => {
    const url = mayBeAsked(input instanceof Request ? input.url : input, this.#server);
    if (this.#only !== null && !this.#only.includes(url.href))
      throw refused("the sign-in wants to go to an address that you have not seen");
    const signal = AbortSignal.any([
      this.#signal,
      AbortSignal.timeout(ANSWER_MS),
      ...(init?.signal == null ? [] : [init.signal]),
    ]);
    const response = await this.#send(url, { ...init, signal, redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw refused("an address of this sign-in leads to another one, which nobody has allowed");
    }
    const { status, headers } = response;
    return new Response(await shortBody(response), { status, headers: plain(headers) });
  };
}

/** The body is unpacked by now, so its old length and form say nothing. */
function plain(headers: Headers): Headers {
  const kept = new Headers();
  for (const name of ["content-type", "www-authenticate"]) {
    const value = headers.get(name);
    if (value !== null) kept.set(name, value);
  }
  return kept;
}

async function shortBody(response: Response): Promise<Uint8Array<ArrayBuffer> | null> {
  if (response.body === null) return null;
  // A server without a sign-in answers with a stream that can stay open.
  if (response.ok && response.headers.get("content-type")?.includes("event-stream") === true) {
    await response.body.cancel();
    return null;
  }
  const parts: Uint8Array[] = [];
  let bytes = 0;
  for await (const part of response.body) {
    bytes += part.length;
    if (bytes > MOST_BYTES) throw refused("an answer of this sign-in does not end");
    parts.push(part);
  }
  return new Uint8Array(Buffer.concat(parts));
}

/** What the library keeps of one sign-in. It is gone with it. */
class OneAttempt implements McpOAuthServerStore {
  #state: McpOAuthState;

  constructor(state: McpOAuthState) {
    this.#state = state;
  }

  load(): McpOAuthState {
    return structuredClone(this.#state);
  }

  save(state: McpOAuthState): void {
    this.#state = structuredClone(state);
  }

  withRefreshLock<T>(work: () => Promise<T>): Promise<T> {
    return work();
  }
}

/** An error of the library can have the words of a stranger in it, or a token. Only what stands here is told. */
function inOurWords(error: unknown, signal: AbortSignal): unknown {
  if (signal.aborted) return refused("stopped, and nothing was kept");
  if (error instanceof ToolError) return error;
  const { name } = error as Error;
  if (name === "TimeoutError") return refused("an address of this sign-in does not answer");
  if (name === "OAuthIssuerMismatchError")
    return refused("the answer is from somebody else than the place that you have seen");
  if (name === "OAuthRegistrationError")
    return refused(
      "the place that gives the tokens does not take this program. --client-id names one that it knows",
    );
  if (name === "OAuthError") return refused("the place that gives the tokens has given none");
  if (error instanceof TypeError) return refused("an address of this sign-in cannot be reached");
  return refused("the server does not say in a known way how one signs in");
}
