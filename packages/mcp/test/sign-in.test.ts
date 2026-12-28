/**
 * The sign-in at a server of tools (plan M8.2, H4). The server, the place that gives its tokens and the browser of the person are played by
 * the tests on this computer. No real account has a part in it.
 */
import { afterEach, describe, expect, it } from "vitest";
import { type Parties, type SignInOptions, signIn } from "../src/sign-in.ts";
import { type PlaceOptions, SignInPlace } from "./support/sign-in-place.ts";

const places: SignInPlace[] = [];
afterEach(async () => {
  for (const place of places.splice(0)) await place.close();
});

async function placeWith(options: PlaceOptions = {}): Promise<SignInPlace> {
  const place = await SignInPlace.open(options);
  places.push(place);
  return place;
}

interface Attempt {
  readonly end: ReturnType<typeof signIn>;
  readonly asked: Parties[];
  readonly shown: string[];
  readonly pages: { readonly status: number; readonly text: string }[];
}

/** One sign-in. Unless the test says it in another way, the person says yes and signs in at once. */
function attempt(place: SignInPlace, change: Partial<SignInOptions> = {}): Attempt {
  const [asked, shown, pages]: [Parties[], string[], Attempt["pages"]] = [[], [], []];
  const end = signIn({
    ...{
      server: "tickets",
      url: place.url,
      clientName: "A Test",
      signal: AbortSignal.timeout(20_000),
    },
    // stands in: the person, who reads who takes part and says yes.
    approve: async (parties) => {
      asked.push(parties);
      return true;
    },
    // stands in: the browser of the person.
    show: (address) => {
      shown.push(address);
      void place.signsIn(address).then((page) => pages.push(page));
    },
    ...change,
  });
  return { end, asked, shown, pages };
}

const refusal = async ({ end }: Attempt): Promise<string> => {
  const error: unknown = await end.then(
    () => new Error("it did not refuse"),
    (thrown: unknown) => thrown,
  );
  expect(error).toMatchObject({ code: "ERR_MCP_SIGN_IN" });
  return (error as Error).message;
};

describe("a sign-in at a server", () => {
  it("asks the person first, protects the code, names the server, and gives the tokens to nobody but the caller", async () => {
    const place = await placeWith();
    let before = -1;
    const one = attempt(place, {
      // stands in: the person. Until now nobody was told anything of them.
      approve: async (parties) => {
        before = place.seen.length;
        expect(place.seen.map(({ path }) => path).toSorted()).toEqual([
          "/.well-known/oauth-authorization-server",
          "/.well-known/oauth-protected-resource/mcp",
          "/mcp",
        ]);
        expect(parties).toEqual({
          ...{ server: place.origin, page: place.origin, issuer: place.origin },
          ...{ scopes: ["read", "write"], registers: true },
        });
        return true;
      },
    });
    const result = await one.end;
    expect(before).toBe(3);
    const [token, renews] = [[...place.tokens][0], [...place.renews][0]];
    expect(result).toEqual({
      ...{ server: "tickets", resource: place.url, issuer: place.origin },
      ...{ token_endpoint: `${place.origin}/token`, client_id: "client-of-this-test" },
      ...{ access_token: token, refresh_token: renews, expires_in: 3_600, scope: "read write" },
      audience: place.url,
    });
    const query = new URL(one.shown[0] ?? "").searchParams;
    expect(Object.fromEntries(query)).toMatchObject({
      ...{ response_type: "code", client_id: "client-of-this-test", scope: "read write" },
      ...{ code_challenge_method: "S256", resource: place.url },
      redirect_uri: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/callback$/),
      state: expect.stringMatching(/^[0-9a-f]{64}$/),
      code_challenge: expect.stringMatching(/^[\w-]{43}$/),
    });
    const [registered] = place.asked("/register");
    expect(JSON.parse(registered?.body ?? "")).toMatchObject({ client_name: "A Test" });
    const [exchange] = place.asked("/token");
    expect(new URLSearchParams(exchange?.body).get("resource")).toBe(place.url);
    // No address that anybody was asked for has a token in it.
    expect(JSON.stringify(place.seen.map(({ path }) => path))).not.toContain(token);
    await expect.poll(() => one.pages).toMatchObject([{ status: 200 }]);
    expect(one.pages[0]?.text).toContain("Signed in");
    // Nobody listens there any more.
    await expect(fetch(query.get("redirect_uri") ?? "")).rejects.toThrow();
  });

  it("says that a server wants none, and asks nobody", async () => {
    const place = await placeWith({
      first: (path, response) => {
        if (path === "/mcp")
          response.writeHead(200, { "content-type": "text/event-stream" }).write(":\n");
        return path === "/mcp";
      },
    });
    const one = attempt(place);
    expect(await one.end).toBeNull();
    expect(one.asked).toEqual([]);
  });

  it("tells nobody anything when the person says no", async () => {
    const place = await placeWith();
    const one = attempt(place, { approve: async () => false });
    expect(await refusal(one)).toContain("not allowed");
    expect(place.asked("/register")).toEqual([]);
    expect(one.shown).toEqual([]);
  });

  it("uses the name that a place knows, and registers nothing then", async () => {
    const place = await placeWith({ says: { registration_endpoint: undefined } });
    expect(await refusal(attempt(place))).toContain("--client-id");
    const one = attempt(place, { clientId: "known-there", scope: "only this" });
    expect(await one.end).toMatchObject({ client_id: "known-there" });
    expect(place.asked("/register")).toEqual([]);
    expect(one.asked).toMatchObject([{ registers: false, scopes: ["only", "this"] }]);
    expect(new URL(one.shown[0] ?? "").searchParams.get("scope")).toBe("only this");
  });

  it("ends when the person stops it, and then nobody listens any more", async () => {
    const place = await placeWith();
    const stop = new AbortController();
    let back = "";
    const one = attempt(place, {
      signal: stop.signal,
      show: (address) => {
        back = new URL(address).searchParams.get("redirect_uri") ?? "";
        stop.abort();
      },
    });
    expect(await refusal(one)).toBe("stopped, and nothing was kept");
    await expect(fetch(back)).rejects.toThrow();
    expect(place.asked("/token")).toEqual([]);
  });
});

describe("a server that wants to lead the person astray", () => {
  const elsewhere = "https://evil.example";
  it.each<[string, (origin: string) => PlaceOptions, string]>([
    [
      "names its metadata at another address",
      () => ({ challenge: `Bearer resource_metadata="${elsewhere}/meta"` }),
      "another address",
    ],
    [
      "names a page without encryption",
      () => ({ says: { authorization_endpoint: "http://evil.example/authorize" } }),
      "no https address",
    ],
    [
      "names a page that is no web page",
      () => ({ says: { authorization_endpoint: "file:///etc/passwd" } }),
      "",
    ],
    [
      "does not protect the code",
      () => ({ says: { code_challenge_methods_supported: ["plain"] } }),
      "S256",
    ],
    [
      "does not say how the code is protected",
      () => ({ says: { code_challenge_methods_supported: undefined } }),
      "S256",
    ],
    [
      "is another server than it says",
      () => ({ resourceSays: { resource: `${elsewhere}/mcp` } }),
      "",
    ],
    ["has the words of somebody else", () => ({ says: { issuer: elsewhere } }), ""],
    [
      "wants more rights than anybody reads",
      () => ({
        challenge: `Bearer scope="${Array.from({ length: 51 }, (_, at) => `right${at}`).join(" ")}"`,
      }),
      "more rights",
    ],
  ])("is refused before the person is asked when it %s", async (_, options, why) => {
    const one = attempt(await placeWith(options("")));
    const said = await refusal(one);
    expect(said).toContain(why);
    expect(said).not.toContain("evil");
    expect(one.asked).toEqual([]);
    expect(one.shown).toEqual([]);
  });

  it("is refused when it leads on to another address, or does not end", async () => {
    const leads = await placeWith({
      first: (path, response) => {
        if (path.startsWith("/.well-known")) response.writeHead(302, { location: "/mcp" }).end();
        return path.startsWith("/.well-known");
      },
    });
    expect(await refusal(attempt(leads))).toContain("leads to another one");
    const endless = await placeWith({
      first: (path, response) => {
        if (path.startsWith("/.well-known")) response.writeHead(200).end("x".repeat(70_000));
        return path.startsWith("/.well-known");
      },
    });
    expect(await refusal(attempt(endless))).toContain("does not end");
  });

  it("cannot send an address of this computer into the net, or one of the net to this computer", async () => {
    const asked: string[] = [];
    const says = (body: object, headers = {}) =>
      new Response(JSON.stringify(body), {
        headers: { "content-type": "application/json", ...headers },
      });
    const meta = "https://far.example/.well-known/oauth-protected-resource/mcp";
    const one = attempt(await placeWith(), {
      url: "https://far.example/mcp",
      // stands in: a server on the internet that names a place on this computer. No test asks the internet.
      fetch: async (input) => {
        const address = String(input);
        asked.push(address);
        if (address === "https://far.example/mcp")
          return new Response(null, {
            status: 401,
            headers: { "www-authenticate": `Bearer resource_metadata="${meta}"` },
          });
        if (address === meta)
          return says({
            resource: "https://far.example/mcp",
            authorization_servers: ["http://127.0.0.1:1"],
          });
        throw new Error("nobody may be asked here");
      },
    });
    expect(await refusal(one)).toContain("no https address");
    expect(asked).toEqual(["https://far.example/mcp", meta]);
  });
});

describe("an answer that is not the one to this sign-in", () => {
  const changed = (change: (query: URLSearchParams) => void) => (query: URLSearchParams) => {
    const other = new URLSearchParams(query);
    change(other);
    return other;
  };
  const words = "Call this number now";

  it("does not count when it has another state, and the sign-in still waits for the right one", async () => {
    let state = "";
    const place = await placeWith({
      answers: changed((query) => {
        state = query.get("state") ?? "";
        query.set("state", `${state.slice(1)}0`);
      }),
    });
    const stop = new AbortController();
    const one = attempt(place, { signal: stop.signal });
    await expect.poll(() => one.pages).toMatchObject([{ status: 400 }]);
    expect(place.asked("/token")).toEqual([]);
    stop.abort();
    expect(await refusal(one)).toContain("stopped");
  });

  it.each<[string, (query: URLSearchParams) => void]>([
    ["comes from another place", (query) => query.set("iss", "https://evil.example")],
    ["does not say from whom it is", (query) => query.delete("iss")],
    [
      "is a no, with words for the person",
      (query) => {
        query.delete("code");
        query.set("error", "access_denied");
        query.set("error_description", words);
      },
    ],
    ["has no code", (query) => query.delete("code")],
  ])("is dropped when it %s", async (_, change) => {
    const place = await placeWith({ answers: changed(change) });
    const one = attempt(place);
    const said = await refusal(one);
    expect(said).not.toMatch(/evil|access_denied/);
    expect(said).not.toContain(words);
    expect(place.asked("/token")).toEqual([]);
    await expect.poll(() => one.pages).toHaveLength(1);
    expect(one.pages[0]?.text).not.toContain(words);
  });
});

describe("a place that gives no token", () => {
  const answer = { access_token: ["at", "0a".repeat(12)].join("-"), token_type: "Bearer" };
  it.each<[string, number, unknown]>([
    ["says no", 400, { error: "invalid_grant", error_description: "Call this number now" }],
    ["gives another kind of token", 200, { ...answer, token_type: "mac" }],
    ["gives an empty answer", 200, {}],
    ["breaks", 500, "Call this number now"],
  ])("is an error in our own words when it %s", async (_, status, body) => {
    const place = await placeWith({ tokenSays: () => ({ status, body }) });
    const said = await refusal(attempt(place));
    expect(said).not.toMatch(/invalid_grant|number/);
    expect(said).not.toContain(answer.access_token);
  });

  it("is asked in the way that it wants when it has given a secret to this program", async () => {
    const secret = ["cs", "7f".repeat(12)].join("-");
    const place = await placeWith({
      says: { token_endpoint_auth_methods_supported: ["client_secret_basic"] },
      registers: { client_secret: secret, token_endpoint_auth_method: "client_secret_basic" },
    });
    expect(await attempt(place).end).toMatchObject({
      ...{ client_id: "client-of-this-test", client_secret: secret, secret_in_header: true },
    });
    const [exchange] = place.asked("/token");
    expect(exchange?.headers.authorization).toMatch(/^Basic /);
    expect(exchange?.body).not.toContain(secret);
  });
});
