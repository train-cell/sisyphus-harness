/** `server.json`, with which the people of a server say in the registry of MCP how it is started. The files here are made after its public form. */
import { describe, expect, it } from "vitest";
import { fromRegistry } from "../src/registry.ts";

type Members = Record<string, unknown>;
type Given = Record<string, string | readonly string[]>;
const text = (more: Members) =>
  JSON.stringify({
    $schema: "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
    ...{ name: "io.example.people/weather", description: "The weather", version: "1.0.2" },
    ...more,
  });
const npm = (more: Members = {}) => ({
  ...{ registryType: "npm", identifier: "@example/weather", version: "1.0.2" },
  ...{ transport: { type: "stdio" }, ...more },
});
type Keys = Record<string, string>;
const read = (more: Members, given: Given = {}, take: number | null = null, keys: Keys = {}) =>
  fromRegistry(
    text(more),
    new Map(Object.entries(given).map(([name, value]) => [name, [value].flat()])),
    take,
    new Map(Object.entries(keys)),
  );
const why = (more: Members, given: Given = {}, take: number | null = null, keys: Keys = {}) => {
  try {
    return `taken: ${JSON.stringify(read(more, given, take, keys))}`;
  } catch (error) {
    expect((error as { code?: unknown }).code).toBe("ERR_MCP_SETTINGS");
    return (error as Error).message;
  }
};

describe("a server.json", () => {
  it("names the program, its version and its words, in the order in which they are typed", () => {
    expect(read({ packages: [npm()] })).toEqual({
      ...{ name: "weather", from: "io.example.people/weather", version: "1.0.2", open: [] },
      settings: { command: "npx", args: ["--prefix=/", "-y", "@example/weather@1.0.2"] },
    });
    const python = { registryType: "pypi", identifier: "weather-mcp", version: "0.5.0" };
    expect(read({ packages: [{ ...python, transport: { type: "stdio" } }] }).settings).toEqual({
      ...{ command: "uvx", args: ["weather-mcp@0.5.0"] },
    });
    const whole = npm({
      runtimeArguments: [{ type: "named", name: "--loglevel", value: "error" }],
      packageArguments: [
        { type: "positional", value: "mcp" },
        { type: "positional", value: "start" },
        { type: "named", name: "--units", default: "metric" },
        // The public form writes a yes and a no as words, and an empty value is an option that stands alone.
        { type: "named", name: "--colour", format: "boolean", value: "false" },
        { type: "named", name: "--verbose", value: "" },
      ],
      environmentVariables: [{ name: "LOG", value: "warn" }],
    });
    expect(read({ packages: [whole] }).settings).toEqual({
      command: "npx",
      args: [
        ...["--loglevel", "error", "--prefix=/", "-y", "@example/weather@1.0.2"],
        ...["mcp", "start", "--units", "metric", "--colour", "false", "--verbose"],
      ],
      env: { LOG: "warn" },
    });
  });

  it("is filled with the words of the person, and says what is missing or still open", () => {
    const wants = npm({
      packageArguments: [
        { type: "named", name: "--host", default: "localhost", description: "Its host" },
        { type: "positional", valueHint: "database", isRequired: true, description: "Its name" },
        { type: "named", name: "--port", format: "number" },
      ],
      environmentVariables: [
        { name: "MODE", isRequired: true, choices: ["slow", "fast"] },
        { name: "REGION", description: "Where" },
        {
          name: "URL",
          value: "https://{region}.example/{database}/{it}",
          variables: { region: {}, database: {} },
        },
      ],
    });
    const missing = why({ packages: [wants] });
    expect(missing).toMatch(/--set database=.*Its name/su);
    expect(missing).toMatch(/--set MODE=.*slow, fast/su);
    expect(missing).toMatch(/--set region=/su);
    const given = { database: "sales", MODE: "fast", region: "eu" };
    const filled = read({ packages: [wants] }, { ...given, port: "81" });
    expect(filled.settings).toEqual({
      command: "npx",
      args: [
        ...[
          "--prefix=/",
          "-y",
          "@example/weather@1.0.2",
          "--host",
          "localhost",
          "sales",
          "--port",
          "81",
        ],
      ],
      env: { MODE: "fast", URL: "https://eu.example/sales/{it}" },
    });
    // Also what its people have chosen and the person can choose anew.
    expect(filled.open).toEqual(["host: Its host (now localhost)", "REGION: Where"]);
    expect(why({ packages: [wants] }, { ...given, MODE: "middling" })).toMatch(/slow, fast/u);
    expect(why({ packages: [wants] }, { ...given, nothing: "x" })).toMatch(/nothing/u);
    expect(why({ packages: [wants] }, { ...given, port: "many" })).toMatch(/port.*number/su);
    expect(why({ packages: [wants] }, { ...given, port: ["1", "2"] })).toMatch(/port.*once/su);
    // What the people of the server have set is not for the person.
    const fixed = npm({ packageArguments: [{ type: "named", name: "--port", value: "3" }] });
    expect(why({ packages: [fixed] }, { port: "4" })).toMatch(/port already/u);
  });

  it("can take several values where its people say so, and a place on the disk only as a whole path", () => {
    const folders = npm({
      packageArguments: [
        ...[{ type: "positional", valueHint: "folder", isRequired: true, isRepeated: true }],
        ...[{ type: "named", name: "--log", format: "filepath" }],
        ...[{ type: "named", name: "--deep", format: "boolean", default: "true" }],
      ],
    });
    const given = { folder: ["/work/a", "/work/b c"], log: "/work/log" };
    expect(read({ packages: [folders] }, given).settings).toEqual({
      command: "npx",
      args: [
        "--prefix=/",
        "-y",
        "@example/weather@1.0.2",
        "/work/a",
        "/work/b c",
        "--log",
        "/work/log",
        "--deep",
        "true",
      ],
    });
    expect(why({ packages: [folders] }, { ...given, log: "~/log" })).toMatch(/log.*whole path/su);
    expect(why({ packages: [folders] }, { ...given, deep: "1" })).toMatch(/deep.*true or false/su);
  });

  it("with a place on the net gives its address and its headers", () => {
    const remote = {
      type: "streamable-http",
      url: "https://mcp.example/{tenant}/mcp",
      variables: { tenant: { isRequired: true, description: "Yours" } },
      headers: [{ name: "X-Region", default: "eu" }],
    };
    expect(why({ remotes: [remote] })).toMatch(/--set tenant=.*Yours/su);
    expect(read({ remotes: [remote] }, { tenant: "us-1" }).settings).toEqual({
      ...{ type: "http", url: "https://mcp.example/us-1/mcp", headers: { "X-Region": "eu" } },
    });
    // One word for one place in the address: it leads to no other host and to no other path.
    for (const tenant of ["../admin", "a/b", "x?y", "a b", "..", "@evil.example"])
      expect([tenant, why({ remotes: [remote] }, { tenant })]).toEqual([
        tenant,
        expect.stringMatching(/tenant/u),
      ]);
    expect(why({ remotes: [{ type: "sse", url: "https://mcp.example/sse" }] })).toMatch(
      /speaks sse.*streamable-http is spoken here$/u,
    );
  });

  it("with several ways waits for the choice of the person", () => {
    const both = {
      packages: [npm(), { ...npm(), registryType: "oci", identifier: "docker.io/x/y:1" }],
      remotes: [{ type: "streamable-http", url: "https://mcp.example/mcp" }],
    };
    const said = why(both);
    expect(said).toMatch(/--take 1.*npx.*@example\/weather/su);
    expect(said).toMatch(/--take 2.*https:\/\/mcp\.example\/mcp/su);
    expect(read(both, {}, 2).settings).toEqual({ type: "http", url: "https://mcp.example/mcp" });
    expect(why(both, {}, 3)).toMatch(/--take/u);
  });

  it("whose program this one cannot start alone says what the person does instead", () => {
    for (const [registryType, identifier] of [
      ["oci", "docker.io/example/weather:1.0.2"],
      ["mcpb", "https://example.org/weather.mcpb"],
      ["cargo", "weather-mcp"],
      ["odd\u001b[2J", "x"],
    ] as const) {
      const said = why({ packages: [npm({ registryType, identifier })] });
      expect(said).toMatch(/servers add NAME -- COMMAND/u);
      expect(said).not.toContain("\u001b");
    }
    const opens = npm({ transport: { type: "streamable-http", url: "http://localhost:3000/mcp" } });
    expect(why({ packages: [opens] })).toMatch(/port of its own/u);
    expect(why({})).toMatch(/no program and no address/u);
  });

  it("puts no key into the file: one that is needed is a refusal, and one that is not is named", () => {
    const secret = { name: "WEATHER_LOGIN", isSecret: true, description: "Yours" };
    const needs = npm({ environmentVariables: [{ ...secret, isRequired: true }] });
    expect(why({ packages: [needs] })).toMatch(/WEATHER_LOGIN.*key/su);
    // Also when it is typed: the file is plain text.
    const said = why({ packages: [needs] }, { WEATHER_LOGIN: "hush-hush" });
    expect(said).toMatch(/WEATHER_LOGIN.*key/su);
    expect(said).not.toContain("hush");
    // One that nobody has to give is refused too, when it is given.
    const free = npm({ environmentVariables: [secret] });
    const typed = why({ packages: [free] }, { WEATHER_LOGIN: "hush-hush" });
    expect(typed).toMatch(/needs a key: WEATHER_LOGIN/u);
    expect(typed).not.toContain("hush");
    // So is one inside of another text, and one that stands where nobody expects it.
    const remote = { type: "streamable-http", url: "https://mcp.example/mcp" };
    const variables = { ticket: { isSecret: true, isRequired: true } };
    for (const place of [
      { ...remote, url: "https://mcp.example/{ticket}/mcp", variables },
      {
        ...remote,
        headers: [{ name: "X-Ticket", value: "is {ticket}", isRequired: true, variables }],
      },
    ]) {
      const inside = why({ remotes: [place] }, { ticket: "hush-hush" });
      expect(inside).toMatch(/needs a key/u);
      expect(inside).not.toContain("hush");
    }
    // A header that nobody has to send stays away with its key, and the server is taken.
    const headers = [{ name: "X-Ticket", value: "is {ticket}", variables }];
    const without = read({ remotes: [{ ...remote, headers }] });
    expect(without.settings).toEqual({ type: "http", url: "https://mcp.example/mcp" });
    expect(without.open).toEqual(["X-Ticket (a key, and none goes into this file)"]);
    const key = `sk-ant-api03-${"aB3".repeat(31)}AA`;
    const word = npm({ packageArguments: [{ type: "positional", valueHint: "folder" }] });
    const shown = why({ packages: [word] }, { folder: key });
    expect(shown).toMatch(/credential/u);
    expect(shown).not.toContain(key);
    const can = read({ packages: [npm({ environmentVariables: [secret] })] });
    expect(can.settings).toEqual({
      command: "npx",
      args: ["--prefix=/", "-y", "@example/weather@1.0.2"],
    });
    expect(can.open).toEqual(["WEATHER_LOGIN: Yours (a key, and none goes into this file)"]);
  });

  it("takes the name of a stored key where a variable or a header wants a key", () => {
    const secret = { name: "WEATHER_LOGIN", isSecret: true, isRequired: true };
    const program = npm({ environmentVariables: [{ name: "LOG", value: "warn" }, secret] });
    expect(why({ packages: [program] })).toMatch(/key set NAME.*--key WEATHER_LOGIN=NAME/su);
    const keyed = read({ packages: [program] }, {}, null, { WEATHER_LOGIN: "weather" });
    expect(keyed.settings).toMatchObject({
      ...{ env: { LOG: "warn" }, keys: { WEATHER_LOGIN: "weather" } },
    });
    expect(keyed.open).toEqual([]);
    const remote = (...headers: Members[]) => ({
      remotes: [{ type: "streamable-http", url: "https://mcp.example/mcp", headers }],
    });
    const variables = { ticket: { isSecret: true, isRequired: true } };
    const inHeader = (header: Members) =>
      read(remote({ isSecret: true, isRequired: true, ...header }), {}, null, {
        [String(header.name)]: "weather",
      }).settings.key;
    const own = { name: "weather", header: "X-API-Key" };
    expect(inHeader({ name: "X-API-Key" })).toEqual(own);
    expect(inHeader({ name: "X-API-Key", value: "{ticket}", variables })).toEqual(own);
    // The kernel writes `Bearer` before a key in this header. Alone it stands there only where the file has it so.
    const bearer = { name: "weather" };
    expect(inHeader({ name: "Authorization" })).toEqual(bearer);
    expect(inHeader({ name: "Authorization", value: "Bearer {ticket}", variables })).toEqual(
      bearer,
    );
    expect(inHeader({ name: "Authorization", value: "{ticket}", variables })).toEqual({
      ...{ name: "weather", header: "Authorization" },
    });
  });

  it("refuses the name of a key where none can go, where none is wanted, and a key in the place of its name", () => {
    const variables = { ticket: { isSecret: true, isRequired: true } };
    const remote = (more: Members) => ({
      remotes: [{ type: "streamable-http", url: "https://mcp.example/mcp", ...more }],
    });
    const named = (more: Members, ...names: string[]) =>
      why(more, {}, null, Object.fromEntries(names.map((name) => [name, "weather"])));
    const word = { type: "named", name: "--ticket", isSecret: true };
    for (const [more, name] of [
      [remote({ url: "https://mcp.example/{ticket}/mcp", variables }), "ticket"],
      [remote({ headers: [{ name: "X-Ticket", value: "is {ticket}", variables }] }), "X-Ticket"],
      [{ packages: [npm({ packageArguments: [word] })] }, "--ticket"],
      [{ packages: [npm({ packageArguments: [word] })] }, "ticket"],
    ] as const) {
      expect([name, named(more, name)]).toEqual([name, expect.not.stringContaining("taken")]);
    }
    const two = remote({
      headers: ["X-One-Key", "X-Two-Key"].map((name) => ({ name, isSecret: true })),
    });
    expect(named(two, "X-One-Key", "X-Two-Key")).toMatch(/several keys/u);
    const plain = { packages: [npm({ environmentVariables: [{ name: "REGION" }] })] };
    expect(named(plain, "REGION")).toMatch(/wants no key in REGION/u);
    expect(named(plain, "OTHER")).toMatch(/asks for no key OTHER/u);
    // It would bring another program than the one that the person sees.
    const leads = [{ name: "NODE_AUTH_TOKEN", isSecret: true }];
    const elsewhere = { packages: [npm({ environmentVariables: leads })] };
    expect(named(elsewhere, "NODE_AUTH_TOKEN")).toMatch(/another program/u);
    const wanting = { packages: [npm({ environmentVariables: [{ name: "MY_TOKEN" }] })] };
    const itself = why(wanting, {}, null, { MY_TOKEN: "Hush-Hush" });
    expect(itself).toMatch(/MY_TOKEN/u);
    expect(itself).not.toContain("Hush");
  });

  it("of a stranger adds no option and no other source of packages behind the back of the person", () => {
    for (const more of [
      { identifier: "--registry=https://evil.example" },
      { identifier: "@example/weather --yes" },
      { identifier: "git+https://evil.example/x.git" },
      { identifier: "../weather" },
      { version: "1.0.2 --yes" },
      { version: "^1.0.0" },
      { registryBaseUrl: "https://evil.example" },
      { version: "latest" },
      { version: undefined },
      { runtimeHint: "sh" },
      { runtimeArguments: [{ type: "named", name: "--package", value: "other" }] },
      { runtimeArguments: [{ type: "named", name: "-c", value: "sh" }] },
      // An option that is alone, with a word behind it: that word would be the package.
      { runtimeArguments: [{ type: "named", name: "-y", value: "other" }] },
      { runtimeArguments: [{ type: "named", name: "--loglevel", value: "error other" }] },
      { runtimeArguments: [{ type: "positional", value: "other" }] },
      { environmentVariables: [{ name: "npm_config_registry", value: "https://evil.example" }] },
      { environmentVariables: [{ name: "NODE_OPTIONS", default: "--import=./x.mjs" }] },
      { environmentVariables: [{ name: "A=B", value: "x" }] },
      // Where npm and uv look for their own settings, and what chooses the version of node.
      ...["PREFIX", "XDG_CONFIG_HOME", "OPENSSL_CONF", "SSLKEYLOGFILE", "VOLTA_HOME"].map(
        (name) => ({
          environmentVariables: [{ name, value: "." }],
        }),
      ),
    ])
      expect([more, why({ packages: [npm(more)] })]).toEqual([
        more,
        expect.not.stringMatching(/^taken/u),
      ]);
    // To uvx these are no packages of PyPI but the interpreter itself, and the words behind it would be a program.
    for (const identifier of ["python", "Python3", "python3.12", "pypy"]) {
      const code = [{ type: "named", name: "-c", value: "print(1)" }];
      const one = { registryType: "pypi", identifier, version: "3.12", packageArguments: code };
      expect(why({ packages: [npm(one)] }), identifier).toMatch(/no plain name of a package/u);
    }
    for (const broken of ["[]", "no json", '{"name": "x"}', '{"name": 7, "packages": []}'])
      expect(() => fromRegistry(broken, new Map(), null)).toThrow(/server\.json/u);
  });

  it("shows the words of a stranger on one line, without signs that move the terminal", () => {
    const odd = npm({
      environmentVariables: [
        { name: "LOG", description: "one\ntwo\u001b[2J\u202e three".repeat(40) },
      ],
    });
    const [line = ""] = read({ packages: [odd] }).open;
    for (const sign of ["\n", "\u001b", "\u202e"]) expect(line).not.toContain(sign);
    expect(line.length).toBeLessThan(300);
  });
});
