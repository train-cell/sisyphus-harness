/**
 * A server of tools that wants a sign-in, and the place that gives its tokens, both played by one server of the test on this computer. No
 * real account and no real place has a part in it. Each test says what goes wrong.
 */
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface PlaceOptions {
  /** It wants a key in this header, in small letters, and no sign-in. `tokens` has the keys that count. */
  readonly keyIn?: string;
  /** Where the messages with a good token go. Without it they get `{}`. */
  readonly behind?: string;
  /** Members that the place says of itself in another way. Undefined takes one away. */
  readonly says?: Readonly<Record<string, unknown>>;
  readonly resourceSays?: Readonly<Record<string, unknown>>;
  /** The whole header of the 401. Null: there is none. */
  readonly challenge?: string | null;
  /** Members that a program gets when it registers. */
  readonly registers?: Readonly<Record<string, unknown>>;
  /** What comes back to the program, instead of a code. */
  readonly answers?: (query: URLSearchParams) => URLSearchParams;
  readonly tokenSays?: (form: URLSearchParams) => {
    readonly status: number;
    readonly body: unknown;
  };
  /** The answer of an address, before anything else looks at it. True: it was answered. */
  readonly first?: (path: string, response: ServerResponse) => boolean;
}

export interface Seen {
  readonly method: string;
  readonly path: string;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
}

// stands in: a server of tools on the internet and the place where one signs in there.
export class SignInPlace {
  readonly seen: Seen[] = [];
  /** Tokens that count now. */
  readonly tokens = new Set<string>();
  /** The words that renew, each once. */
  readonly renews = new Set<string>();
  readonly #options: PlaceOptions;
  readonly #server: Server;
  readonly #codes = new Map<string, URLSearchParams>();
  expiresIn = 3_600;
  /** The rights that were asked for on the page, each time. */
  readonly scopes: (string | null)[] = [];

  private constructor(options: PlaceOptions) {
    this.#options = options;
    this.#server = createServer((request, response) => {
      void this.#answer(request, response).catch((error: unknown) => {
        response.writeHead(500).end(String(error));
      });
    });
  }

  static async open(options: PlaceOptions = {}): Promise<SignInPlace> {
    const place = new SignInPlace(options);
    place.#server.listen(0, "127.0.0.1");
    await once(place.#server, "listening");
    return place;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    this.#server.close();
    await once(this.#server, "close");
  }

  get origin(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  get url(): string {
    return `${this.origin}/mcp`;
  }

  /** The person opens the page, signs in there, and the page leads back to the program. */
  async signsIn(address: string): Promise<{ readonly status: number; readonly text: string }> {
    const page = await fetch(address, { redirect: "manual" });
    const back = page.headers.get("location");
    if (back === null) throw new Error(`the page leads nowhere: ${page.status}`);
    const response = await fetch(back);
    return { status: response.status, text: await response.text() };
  }

  asked(path: string): readonly Seen[] {
    return this.seen.filter((one) => one.path === path);
  }

  #give(): Record<string, unknown> {
    const [token, renews] = ["at", "rt"].map(
      (kind) => `${kind}-${randomBytes(18).toString("hex")}`,
    );
    this.tokens.add(token as string);
    this.renews.add(renews as string);
    return {
      ...{ access_token: token, refresh_token: renews, token_type: "Bearer" },
      ...{ expires_in: this.expiresIn, scope: "read write" },
    };
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { pathname, searchParams } = new URL(request.url ?? "/", this.origin);
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part as Buffer);
    const body = Buffer.concat(parts).toString("utf8");
    this.seen.push({
      method: request.method ?? "",
      path: pathname,
      headers: request.headers,
      body,
    });
    if (this.#options.first?.(pathname, response) === true) return;
    const json = (status: number, value: unknown, headers = {}) =>
      void response
        .writeHead(status, { "content-type": "application/json", ...headers })
        .end(JSON.stringify(value));
    const { origin } = this;
    if (pathname === "/mcp") return this.#serve(request, response, body);
    if (pathname === "/.well-known/oauth-protected-resource/mcp")
      return json(200, {
        ...{ resource: this.url, authorization_servers: [origin], scopes_supported: ["read"] },
        ...this.#options.resourceSays,
      });
    if (pathname === "/.well-known/oauth-authorization-server")
      return json(200, {
        ...{ issuer: origin, authorization_endpoint: `${origin}/authorize` },
        ...{ token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register` },
        ...{ response_types_supported: ["code"], code_challenge_methods_supported: ["S256"] },
        ...{ token_endpoint_auth_methods_supported: ["none"] },
        authorization_response_iss_parameter_supported: true,
        ...this.#options.says,
      });
    if (pathname === "/register")
      return json(201, {
        ...(JSON.parse(body) as object),
        client_id: "client-of-this-test",
        ...this.#options.registers,
      });
    if (pathname === "/authorize") return this.#authorize(searchParams, response);
    if (pathname === "/token") {
      const { status, body: said } =
        this.#options.tokenSays?.(new URLSearchParams(body)) ??
        this.#token(new URLSearchParams(body), request.headers.authorization);
      return json(status, said);
    }
    json(404, {});
  }

  #authorize(query: URLSearchParams, response: ServerResponse): void {
    const code = randomBytes(12).toString("hex");
    this.#codes.set(code, query);
    this.scopes.push(query.get("scope"));
    const plain = new URLSearchParams({ code, state: query.get("state") ?? "", iss: this.origin });
    const back = new URL(query.get("redirect_uri") ?? "");
    back.search = (this.#options.answers?.(plain) ?? plain).toString();
    response.writeHead(302, { location: back.href }).end();
  }

  /** Each word counts once, and a code only with the word that its challenge was made of. */
  #token(form: URLSearchParams, header = ""): { readonly status: number; readonly body: unknown } {
    const refused = { status: 400, body: { error: "invalid_grant", error_description: "no" } };
    if (form.get("resource") !== this.url) return refused;
    if (form.get("grant_type") === "refresh_token") {
      const known = this.renews.delete(form.get("refresh_token") ?? "");
      return known ? { status: 200, body: this.#give() } : refused;
    }
    const [inHeader] = Buffer.from(header.replace(/^Basic /, ""), "base64")
      .toString()
      .split(":");
    const code = form.get("code") ?? "";
    const asked = this.#codes.get(code);
    this.#codes.delete(code);
    const made = createHash("sha256")
      .update(form.get("code_verifier") ?? "")
      .digest("base64url");
    const isRight =
      asked !== undefined &&
      asked.get("code_challenge") === made &&
      asked.get("redirect_uri") === form.get("redirect_uri") &&
      asked.get("client_id") === (form.get("client_id") ?? inHeader) &&
      asked.get("resource") === this.url;
    return isRight ? { status: 200, body: this.#give() } : refused;
  }

  async #serve(request: IncomingMessage, response: ServerResponse, body: string): Promise<void> {
    const { keyIn = "authorization" } = this.#options;
    const given = String(request.headers[keyIn] ?? "");
    if (!this.tokens.has(keyIn === "authorization" ? given.replace(/^Bearer /, "") : given)) {
      const { challenge = this.#challenge() } = this.#options;
      response.writeHead(401, challenge === null ? {} : { "www-authenticate": challenge }).end();
      return;
    }
    const { behind } = this.#options;
    if (behind === undefined) {
      response.writeHead(200, { "content-type": "application/json" }).end("{}");
      return;
    }
    const names = ["accept", "content-type", "mcp-session-id", "mcp-protocol-version"];
    const headers = names.flatMap((name) => {
      const value = request.headers[name];
      return typeof value === "string" ? [[name, value] as [string, string]] : [];
    });
    const { method = "GET" } = request;
    const gone = new AbortController();
    response.once("close", () => gone.abort());
    const answer = await fetch(behind, {
      ...{ method, headers, signal: gone.signal },
      ...(body === "" ? {} : { body }),
    });
    const kept = ["content-type", "mcp-session-id"].flatMap((name) => {
      const value = answer.headers.get(name);
      return value === null ? [] : [[name, value]];
    });
    response.writeHead(answer.status, Object.fromEntries(kept));
    try {
      for await (const part of answer.body ?? []) response.write(part);
    } catch {
      // intentionally ignored: whoever has asked is gone, and so is the answer
    }
    response.end();
  }

  #challenge(): string {
    return `Bearer resource_metadata="${this.origin}/.well-known/oauth-protected-resource/mcp", scope="read write"`;
  }
}
