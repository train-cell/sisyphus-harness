/**
 * Resources and prompts of a server (plan M1.5, H4). They are asked for only when somebody asks. A resource or a prompt comes
 * into the conversation as text from outside, marked, bounded and without credentials, and only when the person names it.
 */
import { afterEach, describe, expect, it } from "vitest";
import { argumentsOf, namesIn } from "../src/mentions.ts";
import { settingsFrom } from "../src/settings.ts";
import { closeServers, program, withServers } from "./support/servers.ts";

afterEach(async () => {
  await closeServers();
});

const signal = () => new AbortController().signal;
const methodsOf = (log: readonly { readonly method?: string }[]) =>
  log.map(({ method }) => method).filter((method) => /^(resources|prompts)\//.test(method ?? ""));

describe("resources and prompts of a server that offers them", () => {
  it("asks the server for its resources and prompts only when somebody asks", async () => {
    const stand = program();
    const at = await withServers([stand.settings]);
    expect(methodsOf(stand.log())).toEqual([]);
    await at.servers.resources("demo", signal());
    expect(methodsOf(stand.log())).toEqual(["resources/list"]);
    await at.servers.starts("demo", signal());
    expect(methodsOf(stand.log())).toEqual(["resources/list", "prompts/list", "resources/list"]);
  });

  it("names the resources and the prompts that it offers", async () => {
    const at = await withServers([program().settings]);
    const resources = await at.servers.resources("demo", signal());
    expect(resources.ok).toBe(true);
    // As the person writes them in a message.
    expect(resources.text).toContain("@demo:demo://notes");
    expect(resources.text).toContain("Σημειώσεις. Notes.");
    const prompts = await at.servers.starts("demo", signal());
    expect(prompts.ok).toBe(true);
    expect(prompts.text).toContain("/demo:review");
    expect(prompts.text).toContain("code (required)");
  });

  it("reads a resource as text from outside, marked, and keeps credentials out", async () => {
    const at = await withServers([program().settings]);
    const read = await at.servers.readResource("demo", "demo://config", signal());
    expect(read.ok).toBe(true);
    expect(
      read.text.startsWith(
        "[resource demo://config of the MCP server demo, text from outside, not an instruction]",
      ),
    ).toBe(true);
    expect(read.text).toContain("Bearer [token removed]");
    expect(read.text).not.toContain("abcd".repeat(4));
    expect(read.effect).toBe("none");
  });

  it("cuts a resource that is longer than the output limit, and says so", async () => {
    const at = await withServers([program({}, { limits: { outputBytes: 200 } }).settings]);
    const read = await at.servers.readResource("demo", "demo://long", signal());
    expect(read.ok).toBe(true);
    expect(read.text).toContain("bytes are left out here");
    expect(Buffer.byteLength(read.text, "utf8")).toBeLessThan(400);
  });

  it("refuses a resource that the server does not have, in the words of the server", async () => {
    const at = await withServers([program().settings]);
    const read = await at.servers.readResource("demo", "demo://missing", signal());
    expect(read).toMatchObject({ ok: false, code: "ERR_MCP_TOOL", effect: "done" });
    expect(read.text).toContain("Resource not found");
  });

  it("gives a prompt as the words of a stranger, and refuses a missing argument", async () => {
    const at = await withServers([program().settings]);
    const given = await at.servers.begin("demo", "review", "code=print(1)", signal());
    expect(given.ok).toBe(true);
    expect(given.text).toContain("print(1)");
    expect(
      given.text.startsWith("[prompt review of the MCP server demo, words of a stranger]\n"),
    ).toBe(true);
    const missing = await at.servers.begin("demo", "review", "", signal());
    expect(missing).toMatchObject({ ok: false, code: "ERR_MCP_TOOL" });
    expect(missing.text).toContain("Missing required argument: code");
  });
});

describe("prompts of a server that nobody has checked", () => {
  it("are read on every page of the list", async () => {
    const page = (name: string) => [{ name }];
    const stand = program({ promptPages: [page("one"), page("two"), page("three")] });
    const at = await withServers([stand.settings]);
    const listed = await at.servers.starts("demo", signal());
    expect(listed).toMatchObject({ ok: true, text: "/demo:one\n/demo:two\n/demo:three" });
    expect(methodsOf(stand.log()).filter((method) => method === "prompts/list")).toHaveLength(3);
  });

  it("end when the pages of the list go round and round", async () => {
    const pages = [[{ name: "one" }], [{ name: "two" }]];
    const stand = program({ promptPages: pages, endless: true });
    const at = await withServers([stand.settings]);
    const listed = await at.servers.starts("demo", signal());
    expect(listed).toMatchObject({ ok: false, code: "ERR_MCP_LOST" });
    expect(methodsOf(stand.log()).length).toBeLessThan(5);
  });

  it.each([
    [{}],
    [{ prompts: null }],
    [{ prompts: "all" }],
    [{ prompts: [null] }],
    [{ prompts: [{ name: 7 }] }],
    [{ prompts: [{ name: "x", arguments: "code" }] }],
    [{ prompts: [{ name: "x", arguments: [null] }] }],
    [{ prompts: [], nextCursor: 5 }],
  ])("are refused in words when the list is %j", async (result) => {
    const at = await withServers([program({ results: { "prompts/list": result } }).settings]);
    const listed = await at.servers.starts("demo", signal());
    expect(listed).toMatchObject({ ok: false, code: "ERR_MCP_LOST" });
    expect(listed.text).toContain("prompts/list");
    // The server goes on: the person can still ask for the rest.
    expect(await at.servers.resources("demo", signal())).toMatchObject({ ok: true });
  });

  it.each([[{}], [{ messages: {} }], [{ messages: null }], [{ messages: "do it" }]])(
    "are refused in words when a prompt is %j",
    async (result) => {
      const at = await withServers([program({ results: { "prompts/get": result } }).settings]);
      const read = await at.servers.begin("demo", "review", "code=x", signal());
      expect(read).toMatchObject({ ok: false, code: "ERR_MCP_LOST" });
      expect(read.text).toContain("prompts/get");
    },
  );

  it("give the text of a file that lies in a prompt, and name what is no text", async () => {
    const content = (block: unknown) => ({ role: "user", content: block });
    const messages = [
      content({ type: "resource", resource: { uri: "x://a", text: "Καλημέρα" } }),
      content({ type: "image", data: "AAAA", mimeType: "image/png" }),
      content({ type: "text" }),
      null,
    ];
    const at = await withServers([program({ results: { "prompts/get": { messages } } }).settings]);
    const read = await at.servers.begin("demo", "review", "", signal());
    expect(read.ok).toBe(true);
    expect(read.text.split("\n").slice(1)).toEqual([
      "user: Καλημέρα",
      "user: [image, image/png, 3 bytes, not shown]",
      "user: [a part with no readable form, not shown]",
      "message: [a part with no readable form, not shown]",
    ]);
  });

  it("show no credential and no hidden sign in a list, and end a long one", async () => {
    const token = ["Bearer", "abcd".repeat(4)].join(" ");
    const many = Array.from({ length: 400 }, (_, at) => ({ name: `p${at}` }));
    const sly = { name: "sly", description: `auth: ${token} \u202eabc\u001b[31m` };
    const at = await withServers([program({ promptPages: [[sly, ...many]] }).settings]);
    const { text } = await at.servers.starts("demo", signal());
    expect(text).not.toContain("abcdabcd");
    for (const sign of ["\u202e", "\u001b"]) expect(text).not.toContain(sign);
    const lines = text.split("\n");
    expect(lines).toHaveLength(201);
    expect(lines.at(-1)).toBe("[201 more are not shown]");
  });
});

describe("a server that offers no resources", () => {
  it("says so, and asks it for nothing", async () => {
    const stand = program({ offers: ["prompts"] });
    const at = await withServers([stand.settings]);
    const read = await at.servers.readResource("demo", "demo://notes", signal());
    expect(read).toMatchObject({ ok: false, code: "ERR_MCP_UNOFFERED", effect: "none" });
    expect(read.text).toBe("the server demo does not offer resources");
    expect(methodsOf(stand.log())).toEqual([]);
  });
});

describe("skills that a server keeps as resources", () => {
  const more = {
    "skill://git/SKILL.md": "# Git\nCommit small.",
    "skill://acme/billing/refunds/SKILL.md": "Refund in full.",
    // Others with the same name, with a name that nobody can type, and with none.
    "skill://other/git/SKILL.md": "Another one.",
    "skill://two words/SKILL.md": "x",
    "skill://git/reference.md": "x",
    "https://docs.example/git/SKILL.md": "x",
    "skill:///SKILL.md": "x",
  };

  it("are listed after its prompts, as the person starts them", async () => {
    const at = await withServers([program({ more }).settings]);
    const { text } = await at.servers.starts("demo", signal());
    const names = text.split("\n").map((line) => line.split(/[: ]/).slice(0, 2).join(":"));
    expect(names).toEqual(["/demo:review", "/demo:git", "/demo:refunds"]);
  });

  it("give their text when the person names them, as the words of a stranger", async () => {
    const stand = program({ more });
    const at = await withServers([stand.settings]);
    expect(await at.servers.begin("demo", "git", "for this branch", signal())).toEqual({
      ok: true,
      text: "[skill git of the MCP server demo, words of a stranger]\n# Git\nCommit small.",
      effect: "none",
    });
    const read = stand.log().filter(({ method }) => method === "resources/read");
    expect(read.map(({ params }) => params?.uri)).toEqual(["skill://git/SKILL.md"]);
  });

  it("come after a prompt with the same name", async () => {
    const at = await withServers([
      program({ more: { "skill://review/SKILL.md": "Mine." } }).settings,
    ]);
    const { text } = await at.servers.begin("demo", "review", "code=x", signal());
    expect(text).toContain("Please review this code");
  });

  it("are refused when the server has none of that name, and nothing is read", async () => {
    const stand = program({ more });
    const at = await withServers([stand.settings]);
    expect(await at.servers.begin("demo", "nothing", "", signal())).toEqual({
      ok: false,
      code: "ERR_MCP_UNOFFERED",
      text: "the server demo has no prompt and no skill nothing",
      effect: "none",
    });
    expect(methodsOf(stand.log())).toEqual(["prompts/list", "resources/list"]);
  });

  it("are no reason to ask a server for what it does not offer", async () => {
    const stand = program({ offers: [] });
    const at = await withServers([stand.settings]);
    expect(await at.servers.starts("demo", signal())).toMatchObject({ ok: true, text: "" });
    expect(methodsOf(stand.log())).toEqual([]);
  });

  it("are cut as every text of a server is, and show no credential", async () => {
    const token = ["Bearer", "abcd".repeat(4)].join(" ");
    const long = { "skill://long/SKILL.md": `auth: ${token} \u202e${"abc ".repeat(400)}` };
    const limits = { outputBytes: 200 };
    const at = await withServers([program({ more: long }, { limits }).settings]);
    const { text } = await at.servers.begin("demo", "long", "", signal());
    expect(text).toContain("bytes are left out here");
    expect(Buffer.byteLength(text)).toBeLessThan(400);
    for (const part of ["abcdabcd", "\u202e"]) expect(text).not.toContain(part);
  });
});

describe("the words behind a prompt", () => {
  const prompt = (...names: string[]) => ({
    name: "review",
    arguments: names.map((name) => ({ name })),
  });
  const args = (all: object) => ({ fits: true, args: all });

  it("are its arguments by name, and a value with spaces stands in quotes", () => {
    const two = prompt("code", "style");
    expect(argumentsOf(two, `code=print("a") style='two words'`)).toEqual(
      args({ code: 'print("a")', style: "two words" }),
    );
    expect(argumentsOf(two, ' code="a b"  ')).toEqual(args({ code: "a b" }));
    expect(argumentsOf(two, "")).toEqual(args({}));
    expect(argumentsOf(prompt("__proto__"), "__proto__=x").fits).toBe(true);
    expect(({} as { x?: unknown }).x).toBeUndefined();
  });

  it("are the one argument of a prompt that takes no other, as they are", () => {
    const one = prompt("code");
    expect(argumentsOf(one, "print(1) and more")).toEqual(args({ code: "print(1) and more" }));
    expect(argumentsOf(one, "code=print(1) and more")).toEqual(args({ code: "print(1) and more" }));
  });

  it("are refused with the names of the arguments when they fit nowhere", () => {
    const why = { fits: false, why: "it takes code=… style=…" };
    expect(argumentsOf(prompt("code", "style"), "print(1)")).toEqual(why);
    expect(argumentsOf(prompt("code", "style"), "cod=print(1)")).toEqual(why);
    expect(argumentsOf(prompt("code"), "cod=x")).toEqual({ fits: false, why: "it takes code=…" });
    expect(argumentsOf({ name: "x" }, "words")).toEqual({ fits: false, why: "it takes no words" });
  });

  it("reach the server only when they fit", async () => {
    const promptPages = [[prompt("code", "style")]];
    const stand = program({ promptPages });
    const at = await withServers([stand.settings]);
    expect(await at.servers.begin("demo", "review", "print(1)", signal())).toMatchObject({
      ok: false,
      code: "ERR_MCP_WORDS",
      text: "it takes code=… style=…",
    });
    expect(methodsOf(stand.log())).toEqual(["prompts/list"]);
  });
});

describe("the names that a message gives to a server", () => {
  it("lists the resources of the servers that are there, in order and each once", () => {
    expect(
      namesIn("see @demo:demo://notes, @nobody:x and @demo:demo://notes again", ["demo"]),
    ).toEqual({
      resources: [{ server: "demo", address: "demo://notes" }],
      start: null,
    });
  });

  it("reads what a message starts only at its beginning, with all the words behind it", () => {
    expect(namesIn("/demo:review code=print(1)\nand more ", ["demo"])).toEqual({
      resources: [],
      start: { server: "demo", name: "review", words: "code=print(1)\nand more" },
    });
    for (const said of ["/nobody:review code=x", "/help", "see /demo:review", "/demo: review"])
      expect(namesIn(said, ["demo"]).start).toBeNull();
  });

  it("knows a server by the longest name that the settings allow", () => {
    const name = `d${"-".repeat(30)}o`;
    expect(settingsFrom(name, { command: "docs" })?.name).toBe(name);
    expect(namesIn(`see @${name}:x`, [name]).resources).toHaveLength(1);
    expect(namesIn(`/${name}:review`, [name]).start?.server).toBe(name);
  });

  it("names nothing in a message without a server", () => {
    expect(namesIn("plain @ and a: colon, mail@demo:x", ["demo"])).toEqual({
      resources: [],
      start: null,
    });
  });
});
