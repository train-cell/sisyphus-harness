import { describe, expect, it } from "vitest";
import { checkSettings, requestFor, type ServerSettings, settingsFrom } from "../src/settings.ts";

const base = { kind: "stdio", name: "demo", command: "server" } as const;
const http = { kind: "http", name: "demo", url: "https://example.com/mcp" } as const;

function said(settings: ServerSettings): string {
  try {
    checkSettings(settings);
    return "fine";
  } catch (error) {
    const { code, message } = error as { code: string; message: string };
    return `${code} ${message}`;
  }
}

describe("the settings of a server", () => {
  it("are taken when they are whole", () => {
    expect([said(base), said(http)]).toEqual(["fine", "fine"]);
    expect(said({ ...http, url: "http://localhost:3000/mcp" })).toBe("fine");
    expect(said({ ...http, url: "http://[::1]:3000/mcp" })).toBe("fine");
  });

  it.each<[string, ServerSettings, string]>([
    ["a name with a space", { ...base, name: "a b" }, "name that cannot be used"],
    ["a name that ends one too early", { ...base, name: "a__b" }, "name that cannot be used"],
    ["no command", { ...base, command: " " }, "no usable command"],
    ["no address", { ...http, url: "example" }, "no usable address"],
    ["another protocol", { ...http, url: "file:///etc/passwd" }, "no usable address"],
    ["a password in the address", { ...http, url: "https://a:b@example.com" }, "password"],
    ["a key in the address", { ...http, url: "https://example.com/mcp?api_key=x" }, "credential"],
    ["plain HTTP to another computer", { ...http, url: "http://example.com" }, "needs https"],
    [
      "a name that only begins like this computer",
      { ...http, url: "http://127.0.0.1.example.com" },
      "needs https",
    ],
    ["a token in the environment", { ...base, env: { GITHUB_TOKEN: "x" } }, "credential"],
    ["a credential in a header", { ...http, headers: { Authorization: "x" } }, "credential"],
    ["a limit below zero", { ...base, limits: { callMs: -1 } }, "no usable limit callMs"],
  ])("are refused with %s", (_what, settings, why) => {
    expect(said(settings)).toMatch(new RegExp(`^ERR_MCP_SETTINGS .*${why}`));
  });

  it("are refused with a credential wherever it stands, by its form or by the word before it", () => {
    const key = `ghp_${"a1B2".repeat(9)}`;
    for (const settings of [
      { ...base, args: ["--auth", key] },
      { ...base, args: [`--url=https://example.com/${key}`] },
      { ...base, args: ["--token=tiger"] },
      { ...base, args: ["--api-key", "tiger"] },
      { ...base, env: { GITHUB_PAT: key } },
      { ...http, url: `https://example.com/mcp/${key}` },
      { ...http, headers: { "X-Who": key } },
    ]) {
      expect(said(settings)).toMatch(/^ERR_MCP_SETTINGS .*credential/);
      expect(said(settings)).not.toMatch(/tiger|a1B2/);
    }
    for (const args of [["--token-file", "/x"], ["--tokens=5"], ["--token"], ["--key", "--x"]])
      expect(said({ ...base, args })).toBe("fine");
  });

  it("never repeat a credential in the error", () => {
    expect(said({ ...base, env: { API_KEY: "tiger" } })).not.toContain("tiger");
  });

  it("say what the kernel is asked", () => {
    expect(requestFor({ ...base, args: ["--root", "."] })).toEqual({
      permission: "process_exec",
      tool_class: "mcp",
      command: { argv: ["server", "--root", "."] },
    });
    const target = (url: string) => requestFor({ ...http, url }).target;
    expect([target(http.url), target("http://127.0.0.1/x"), target("http://[::1]:81/")]).toEqual([
      "example.com:443",
      "127.0.0.1:80",
      "[::1]:81",
    ]);
  });
});

describe("the shared form of settings", () => {
  it("is read, and what this client cannot do is refused", () => {
    expect(settingsFrom("files", { command: "npx", args: ["-y", "x"], timeout: 5_000 })).toEqual({
      kind: "stdio",
      name: "files",
      command: "npx",
      args: ["-y", "x"],
      limits: { callMs: 5_000 },
    });
    expect(settingsFrom("docs", { url: "https://example.com/mcp" })).toEqual({
      ...http,
      name: "docs",
    });
    const oauth = { clientId: "known-there", scope: "read", callbackPort: 8_123 };
    expect(settingsFrom("docs", { url: "https://example.com/mcp", oauth })).toEqual({
      ...{ ...http, name: "docs" },
      signIn: { clientId: "known-there", scope: "read", port: 8_123 },
    });
    expect(settingsFrom("off", { command: "x", enabled: false })).toBeNull();
    for (const entry of [
      {},
      { command: "x", cwd: "/" },
      { url: "https://example.com", oauth: { clientSecret: "a-word-for-this-test" } },
      { url: "https://example.com", oauth: { clientRegistration: "cimd" } },
      { url: "https://example.com", oauth: { authServerMetadataUrl: "https://example.org/x" } },
      { command: "x", env: { SECRET: "a" } },
      "text",
    ])
      expect(() => settingsFrom("bad", entry)).toThrow('the MCP server "bad"');
  });

  it("has the name of a stored key for an address, with its header", () => {
    const at = { url: "https://example.com/mcp" };
    const key = { name: "tickets", header: "X-API-Key" };
    expect(settingsFrom("docs", { ...at, key })).toEqual({ ...http, name: "docs", key });
    expect(settingsFrom("docs", { ...at, key: { name: "tickets" } })).toEqual({
      ...{ ...http, name: "docs" },
      key: { name: "tickets" },
    });
  });

  it("refuses a key that is no name, a header with another meaning and a second way to say who asks, and repeats none", () => {
    // Somebody can have typed the key itself where its name belongs. Made up here, and in pieces.
    const typed = ["sk-", "9f2c".repeat(4), "77ab"].join("");
    const at = { url: "https://example.com/mcp" };
    for (const entry of [
      { ...at, key: typed },
      { ...at, key: { name: typed } },
      { ...at, key: { name: "With Space" } },
      { ...at, key: { header: "X-API-Key" } },
      { ...at, key: { name: "tickets", value: typed } },
      { ...at, key: { name: "tickets", header: typed.repeat(9) } },
      ...["Host", "accept", "MCP-Session-Id", "content-type", "x key", ""].map((header) => ({
        ...at,
        key: { name: "tickets", header },
      })),
      { ...at, key: { name: "tickets" }, oauth: { clientId: "known-there" } },
      { command: "x", key: { name: "tickets" } },
      // Keys of small letters and digits alone: each has the form of a name too.
      ...[
        `fc-${"9f2c".repeat(8)}`,
        "9f2c".repeat(5),
        ["9f2c9f2c", "9f2c", "49f2", "89f2", "9f2c9f2c9f2c"].join("-"),
      ].flatMap((alike) => [
        { ...at, key: { name: alike } },
        { ...at, key: { name: "tickets", header: alike } },
        { command: "x", keys: { TICKETS: alike } },
        // The two were changed over.
        { command: "x", keys: { [`K${"9F2c".repeat(6)}`]: "tickets" } },
      ]),
    ]) {
      const refusal = () => settingsFrom("bad", entry);
      expect(refusal, JSON.stringify(entry)).toThrow('the MCP server "bad"');
      expect(refusal).not.toThrow("9f2c");
    }
    for (const name of ["tickets-of-the-company-2026.prod", "internationalization-key"])
      expect(settingsFrom("docs", { ...at, key: { name } })).toMatchObject({ key: { name } });
  });
});
