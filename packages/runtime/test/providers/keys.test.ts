/**
 * Keys (plan 5.4): only the broker gives one. Every variable that the vendor SDKs read is planted here, with a value that
 * would show in a request. The fake secrets are made at run time.
 */
import { randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type Credential,
  type CredentialRequest,
  Secret,
} from "../../src/providers/credentials.ts";
import { type FetchFunction, guardedFetch } from "../../src/providers/transport.ts";
import { closeRawServers, openaiSse, rawServer } from "../support/raw-server.ts";
import { adapterFor, DIALECTS, read, request, type TestDialect } from "../support/replay.ts";

const planted = `planted-${randomBytes(12).toString("hex")}`;
const VARIABLES = [
  "OPENAI_API_KEY",
  "OPENAI_ADMIN_KEY",
  "OPENAI_ORG_ID",
  "OPENAI_PROJECT_ID",
  "OPENAI_WEBHOOK_SECRET",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_OAUTH_TOKEN",
  "ANTHROPIC_FEDERATION_RULE_ID",
  "ANTHROPIC_ORGANIZATION_ID",
  "ANTHROPIC_IDENTITY_TOKEN",
  "ANTHROPIC_WORKSPACE_ID",
  "ANTHROPIC_SERVICE_ACCOUNT_ID",
  "OPENROUTER_API_KEY",
  "GEMINI_API_KEY",
];

beforeEach(() => {
  for (const name of VARIABLES) vi.stubEnv(name, planted);
  vi.stubEnv("OPENAI_BASE_URL", `https://${planted}.example.com/v1`);
  vi.stubEnv("ANTHROPIC_BASE_URL", `https://${planted}.example.com`);
  vi.stubEnv("OPENAI_CUSTOM_HEADERS", `authorization: Bearer ${planted}\nx-planted: ${planted}`);
  vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", `x-api-key: ${planted}\nanthropic-beta: ${planted}`);
  vi.stubEnv("PI_CACHE_RETENTION", "long");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await closeRawServers();
});

/** The headers that Node adds for every request, whoever makes it. */
const OF_NODE = [
  "host",
  "connection",
  "accept-language",
  "sec-fetch-mode",
  "accept-encoding",
  "content-length",
  "transfer-encoding",
];

const brokerWith = (scheme: Credential["scheme"], value: string) => {
  const asked: CredentialRequest[] = [];
  return {
    asked,
    // stands in: the kernel that gives out the key of a provider. The tests see what is asked of it, and how the key goes on.
    broker: {
      credentialFor: async (wanted: CredentialRequest) => {
        asked.push(wanted);
        return { scheme, secret: new Secret(value) };
      },
    },
  };
};

describe.each(DIALECTS)("a request through %s", (dialect: TestDialect) => {
  it("carries nothing from the environment, and works on this computer without a broker", async () => {
    const server = await rawServer({ body: openaiSse([{ content: "ok" }], "stop") });
    await read(adapterFor(dialect, server.url).stream(request("Γεια")));
    const seen = server.seen[0];
    expect(seen).toBeDefined();
    expect(JSON.stringify(seen)).not.toContain(planted);
    const ours = Object.keys(seen?.headers ?? {}).filter((name) => !OF_NODE.includes(name));
    expect(ours.sort()).toEqual(
      [
        "accept",
        "content-type",
        "user-agent",
        ...(dialect === "anthropic" ? ["anthropic-version"] : []),
      ].sort(),
    );
    // The variable PI_CACHE_RETENTION would ask for a cache of 24 hours.
    expect(seen?.body).not.toMatch(/cache/);
  });

  it("carries the key of the broker in its one header, asked for this endpoint", async () => {
    const real = `real-${randomBytes(12).toString("hex")}`;
    for (const scheme of ["bearer", "api_key"] as const) {
      const server = await rawServer({ body: openaiSse([], "stop") });
      const { asked, broker } = brokerWith(scheme, real);
      await read(adapterFor(dialect, server.url, { broker }).stream(request("Γεια")));
      expect(asked).toEqual([{ providerId: "local-replay", origin: server.url }]);
      const headers = server.seen[0]?.headers;
      const holding = Object.entries(headers ?? {}).filter(([, value]) =>
        String(value).includes(real),
      );
      expect(holding).toEqual([
        scheme === "bearer" ? ["authorization", `Bearer ${real}`] : ["x-api-key", real],
      ]);
      expect(server.seen[0]?.body).not.toContain(real);
    }
  });

  it("is never sent outside this computer without a credential, planted keys or not", async () => {
    const sent: string[] = [];
    // stands in: the network, because nothing may leave this computer when the test is red.
    const watch: FetchFunction = async (input) => {
      sent.push(String(input));
      return new Response("", { status: 500 });
    };
    for (const broker of [undefined, { credentialFor: async () => null }]) {
      const adapter = adapterFor(dialect, "https://models.example.com", {
        fetch: watch,
        ...(broker === undefined ? {} : { broker }),
      });
      const attempt = adapter.stream(request("Γεια"));
      const { message } = await read(attempt);
      expect(message.stopReason).toBe("error");
      expect(attempt.refused()?.code).toBe("ERR_CREDENTIAL_MISSING");
      await expect(adapter.listModels(new AbortController().signal)).rejects.toMatchObject({
        code: "ERR_CREDENTIAL_MISSING",
      });
    }
    expect(sent).toEqual([]);
  });

  it("does not follow a redirect with the key to another address", async () => {
    const other = await rawServer({ body: "" });
    const server = await rawServer({ status: 307, headers: { location: other.url }, body: "" });
    const { broker } = brokerWith("bearer", "real-key");
    const attempt = adapterFor(dialect, server.url, { broker }).stream(request("Γεια"));
    expect((await read(attempt)).message.stopReason).toBe("error");
    expect(server.seen).toHaveLength(1);
    expect(other.seen).toEqual([]);
  });

  it("does not put the key into the error of a failed request", async () => {
    const real = `real-${randomBytes(12).toString("hex")}`;
    const { broker } = brokerWith("bearer", real);
    const adapter = adapterFor(dialect, "https://models.example.com", {
      broker,
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    const { message } = await read(adapter.stream(request("Γεια")));
    expect(inspect(message, { depth: 9 })).not.toContain(real);
  });
});

describe("the transport", () => {
  it("sends to the configured endpoint only, whatever the SDK asks for", async () => {
    const sent: string[] = [];
    const { asked, broker } = brokerWith("bearer", "real-key");
    const send = guardedFetch({
      providerId: "p",
      baseUrl: "https://models.example.com/v1",
      dialectHeaders: {},
      broker,
      fetch: async (input) => {
        sent.push(String(input));
        return new Response("");
      },
    });
    for (const elsewhere of [
      "https://other.example.com/v1/chat",
      "http://models.example.com/v1/chat",
      "https://models.example.com:8443/v1/chat",
      "https://models.example.com/v10/chat",
      "https://models.example.com/v1/../admin",
    ]) {
      await expect(send(elsewhere, undefined, null)).rejects.toMatchObject({
        code: "ERR_ENDPOINT",
      });
    }
    expect([sent, asked]).toEqual([[], []]);
    await send("https://models.example.com/v1/chat", undefined, null);
    expect(sent).toEqual(["https://models.example.com/v1/chat"]);
  });
});

describe("a secret", () => {
  it("does not print", () => {
    const secret = new Secret("the-value");
    for (const shown of [String(secret), JSON.stringify({ secret }), inspect({ secret })]) {
      expect(shown).not.toContain("the-value");
      expect(shown).toContain("[secret]");
    }
  });
});
