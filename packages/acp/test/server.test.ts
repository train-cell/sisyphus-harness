/**
 * The protocol as an editor sees it, line by line: what the server takes, what it refuses, and what it shows. `work` and `load` are what the
 * caller of this package gives, and here they say exactly what a test wants to see on the wire. The runs behind them, with the kernel and the
 * whole program, are in packages/cli/test/acp.
 */
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type AcpOptions,
  MAX_MESSAGE_BYTES,
  MAX_PROMPT_BYTES,
  type Prompt,
  serveEditor,
  WORDS,
} from "../src/index.ts";
import { ndJsonStream, RequestError } from "../src/protocol.ts";

type Json = Record<string, unknown>;
const JSON_RPC = { jsonrpc: "2.0" };

let base: string;
let root: string;
let wire: Wire;
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "acp-")));
  root = join(base, "έργο του Γιάννη");
  mkdirSync(join(root, "κώδικας"), { recursive: true });
  mkdirSync(join(base, "έργο του Γιάννη 2"));
  writeFileSync(join(root, "a.txt"), "ένα\n");
  symlinkSync(join(base, "έργο του Γιάννη 2"), join(root, "link"));
});
afterEach(async () => {
  await wire.server.close();
  rmSync(base, { recursive: true });
});

/** Both ends of the pipes of a server. */
class Wire {
  readonly heard: Json[] = [];
  readonly server: ReturnType<typeof serveEditor>;
  readonly #in = new TransformStream<Uint8Array, Uint8Array>();
  readonly #writer = this.#in.writable.getWriter();
  #count = 0;

  constructor(options: Partial<AcpOptions> = {}) {
    const out = new TransformStream<Uint8Array, Uint8Array>();
    this.server = serveEditor(
      {
        info: { name: "acp-test", title: "Test", version: "0.0.0" },
        ...{ words: WORDS.en, root },
        work: async () => "end_turn",
        load: async () => undefined,
        list: async () => ({ conversations: [], next: null }),
        modes: ["ask", "plan"],
        why: () => "it went wrong",
        ...options,
      },
      ndJsonStream(out.writable, this.#in.readable, { maxMessageBytes: MAX_MESSAGE_BYTES }),
    );
    void this.#listens(out.readable);
  }

  async #listens(out: ReadableStream<Uint8Array>): Promise<void> {
    let open = "";
    const decoder = new TextDecoder();
    for await (const piece of out) {
      const lines = (open + decoder.decode(piece, { stream: true })).split("\n");
      open = lines.pop() ?? "";
      this.heard.push(...lines.map((line) => JSON.parse(line) as Json));
    }
  }

  writes(line: string): Promise<void> {
    return this.#writer.write(new TextEncoder().encode(`${line}\n`));
  }

  ends(): Promise<void> {
    return this.#writer.close();
  }

  /** What the server answers to a request: its result, or its error. */
  async asks(method: string, params: Json): Promise<Json> {
    this.#count += 1;
    const id = this.#count;
    await this.writes(JSON.stringify({ ...JSON_RPC, id, method, params }));
    return this.answerTo(id);
  }

  async answerTo(id: number | null): Promise<Json> {
    return this.hears((one) => one.id === id && one.method === undefined);
  }

  async hears(is: (message: Json) => boolean): Promise<Json> {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const found = this.heard.find(is);
      if (found !== undefined) return found;
      await new Promise((done) => setTimeout(done, 10));
    }
    throw new Error("the server has not said it");
  }

  async opens(cwd = root, mcpServers: readonly Json[] = []): Promise<string> {
    const { result } = await this.asks("session/new", { cwd, mcpServers });
    return (result as { sessionId: string }).sessionId;
  }

  says(sessionId: string, ...prompt: Json[]): Promise<Json> {
    return this.asks("session/prompt", { sessionId, prompt });
  }

  get updates(): Json[] {
    return this.heard
      .filter(({ method }) => method === "session/update")
      .map(({ params }) => (params as { update: Json }).update);
  }
}

const wired = async (options?: Partial<AcpOptions>): Promise<Wire> => {
  const one = new Wire(options);
  await one.asks("initialize", { protocolVersion: 1, clientCapabilities: {} });
  return one;
};
const text = (words: string) => ({ type: "text", text: words });
const link = (uri: string) => ({ type: "resource_link", name: "x", uri });
const badly = (message: RegExp | string, code = -32602) => ({
  error: { code, message: expect.stringMatching(message) },
});
const program = { name: "tools‮", command: "/bin/sh", args: [], env: [] };

describe("what it refuses", () => {
  it.each([
    ["a relative folder", () => "κώδικας", "absolute"],
    ["a folder that is not there", () => join(root, "nothing"), "does not exist"],
    ["a file", () => join(root, "a.txt"), "not a folder"],
    ["the folder above the project", () => base, "outside"],
    ["a folder whose name only begins like the project", () => `${root} 2`, "outside"],
    ["a link that leads out of the project", () => join(root, "link"), "outside"],
    ["a way that leads out of the project", () => `${root}/κώδικας/../../`, "outside"],
  ])("%s, for a new conversation and for one of before", async (_, cwd, why) => {
    let loads = 0;
    wire = await wired({
      load: async () => {
        loads += 1;
      },
    });
    const given = { cwd: cwd(), mcpServers: [] };
    expect(await wire.asks("session/new", given)).toMatchObject(badly(why));
    expect(await wire.asks("session/load", { ...given, sessionId: "s" })).toMatchObject(badly(why));
    expect(loads).toBe(0);
  });

  it.each([
    ["no text", [], "needs some text"],
    ["only spaces", [text(" \n\t")], "needs some text"],
    ["a picture", [text("x"), { type: "image", data: "", mimeType: "image/png" }], "not image"],
    ["a sound", [{ type: "audio", data: "", mimeType: "audio/wav" }], "not audio"],
    [
      "a file that it brings along as bytes",
      [text("x"), { type: "resource", resource: { uri: "file:///a", blob: "eA==" } }],
      "as text",
    ],
    [
      "nothing but a file of another computer",
      [{ type: "resource", resource: { uri: "file://elsewhere/a", text: "x" } }],
      "no file",
    ],
    ["a link to a file of another computer", [link("file://elsewhere/a")], "no file"],
    ["more than a prompt may hold", [text("α".repeat(MAX_PROMPT_BYTES / 2 + 1))], "too large"],
  ])("a prompt with %s", async (_, prompt, why) => {
    let works = 0;
    wire = await wired({
      work: async () => {
        works += 1;
        return "end_turn";
      },
    });
    expect(await wire.says(await wire.opens(), ...prompt)).toMatchObject(badly(why));
    expect(works).toBe(0);
  });

  it("a conversation that it has not opened, and one that its caller does not want", async () => {
    wire = await wired({
      load: () => Promise.reject(new RequestError(-32002, "the kernel has no such session")),
    });
    expect(await wire.says("session-1", text("x"))).toMatchObject(badly("load it first", -32002));
    const loaded = await wire.asks("session/load", { sessionId: "s", cwd: root, mcpServers: [] });
    expect(loaded).toMatchObject(badly("no such session", -32002));
    // It is not open after that.
    expect(await wire.says("s", text("x"))).toMatchObject(badly("load it first", -32002));
  });

  it("a prompt in a folder that has become a way out of the project since its conversation was opened", async () => {
    let works = 0;
    wire = await wired({
      work: async () => {
        works += 1;
        return "end_turn";
      },
    });
    // A run of another conversation may change the project, and so it can put a link there.
    const below = join(root, "κώδικας");
    const sessionId = await wire.opens(below);
    renameSync(below, join(root, "πριν"));
    expect(await wire.says(sessionId, text("x"))).toMatchObject(badly("does not exist"));
    symlinkSync(join(base, "έργο του Γιάννη 2"), below);
    expect(await wire.says(sessionId, text("x"))).toMatchObject(badly("outside"));
    rmSync(below);
    symlinkSync(root, below);
    expect(await wire.says(sessionId, text("x"))).toMatchObject(badly("another place"));
    expect(works).toBe(0);
    rmSync(below);
    renameSync(join(root, "πριν"), below);
    expect(await wire.says(sessionId, text("x"))).toMatchObject({ result: {} });
  });

  it("a second prompt, and to load, while one works", async () => {
    const hold = Promise.withResolvers<void>();
    wire = await wired({ work: () => hold.promise.then(() => "end_turn") });
    const sessionId = await wire.opens();
    const first = wire.says(sessionId, text("ένα"));
    expect(await wire.says(sessionId, text("δύο"))).toMatchObject(badly("still running"));
    const loaded = await wire.asks("session/load", { sessionId, cwd: root, mcpServers: [] });
    expect(loaded).toMatchObject(badly("still running"));
    hold.resolve();
    expect(await first).toMatchObject({ result: { stopReason: "end_turn" } });
    expect(await wire.says(sessionId, text("τρία"))).toMatchObject({ result: {} });
  });

  it("a prompt, and to load again, while a conversation is being shown, and it does not end before that", async () => {
    const hold = Promise.withResolvers<void>();
    let isOver = false;
    wire = await wired({
      load: async ({ signal }) => {
        signal.addEventListener("abort", () => hold.resolve());
        await hold.promise;
        // What it still has to put down takes a moment, and the program would go in the middle of it.
        await new Promise((done) => setTimeout(done, 50));
        isOver = true;
      },
    });
    const sessionId = await wire.opens();
    const given = { sessionId, cwd: root, mcpServers: [] };
    void wire.asks("session/load", given).catch(() => undefined); // intentionally ignored: the server goes before it answers
    expect(await wire.asks("session/load", given)).toMatchObject(badly("being shown"));
    expect(await wire.says(sessionId, text("x"))).toMatchObject(badly("being shown"));
    await wire.server.close();
    expect(isOver).toBe(true);
  });

  it("everything before the first word of the protocol", async () => {
    wire = new Wire();
    const early = await wire.asks("session/new", { cwd: root, mcpServers: [] });
    expect(early).toMatchObject({ error: {} });
    expect(await wire.asks("initialize", { protocolVersion: 1 })).toMatchObject({
      result: {
        ...{ protocolVersion: 1, authMethods: [], agentInfo: { name: "acp-test" } },
        agentCapabilities: { loadSession: true },
      },
    });
  });

  it("what is no message, and goes on after it", async () => {
    wire = await wired();
    await wire.writes("this is no JSON");
    expect(await wire.answerTo(null)).toMatchObject({ error: { code: -32700 } });
    expect(await wire.asks("session/no_such_thing", {})).toMatchObject({ error: { code: -32601 } });
    expect(await wire.asks("session/new", { cwd: 7 })).toMatchObject({ error: { code: -32602 } });
    expect(await wire.opens()).toMatch(/^session-[0-9a-f]{24}$/);
  });

  it("a message without an end", async () => {
    wire = await wired();
    const line = "x".repeat(MAX_MESSAGE_BYTES + 10);
    // intentionally ignored: the server can have closed its end while the rest is written
    void wire.writes(line).catch(() => undefined);
    expect(await wire.server.closed).toBe(WORDS.en.tooLarge);
  });
});

describe("a prompt", () => {
  it("brings the text, with the files that the person has named as their paths", async () => {
    const got: Omit<Prompt, "brought" | "signal" | "editor" | "mode">[] = [];
    wire = await wired({
      work: async ({ sessionId, folder, text: words }) => {
        got.push({ sessionId, folder, text: words });
        return "end_turn";
      },
    });
    const place = join(root, "κώδικας");
    // The same name with accents as signs of their own, as macOS writes it.
    const sessionId = await wire.opens(place.normalize("NFD"));
    const file = pathToFileURL(join(root, "a.txt")).href;
    await wire.says(sessionId, text("Κοίτα το "), link(file), text(" και πες"), text("τέλος"));
    await wire.says(sessionId, link("https://example.org/a?b"));
    expect(got).toEqual([
      { sessionId, folder: place, text: `Κοίτα το \`${join(root, "a.txt")}\` και πες\nτέλος` },
      { sessionId, folder: place, text: "`https://example.org/a?b`" },
    ]);
  });

  it("brings the text of a file that the editor sends along, apart from the words, with its place and its lines", async () => {
    const got: Pick<Prompt, "text" | "brought">[] = [];
    wire = await wired({
      work: async ({ text: words, brought }) => {
        got.push({ text: words, brought });
        return "end_turn";
      },
    });
    const first = await wire.asks("initialize", { protocolVersion: 1 });
    expect(first.result).toMatchObject({
      agentCapabilities: {
        promptCapabilities: { image: false, audio: false, embeddedContext: true },
      },
    });
    const place = join(root, "κώδικας", "a b.ts");
    const file = pathToFileURL(place).href;
    const brings = (uri: string) => ({ type: "resource", resource: { uri, text: `of ${uri}` } });
    const said = [`${file}#L3:9`, `${file}#L4-L5`, `${file}#L7`, `${file}#top`, "untitled:1\n2"];
    await wire.says(await wire.opens(), text("Κοίτα "), ...said.map(brings), text(" και πες"));
    const name = "κώδικας/a b.ts";
    const lines = (from: number, to: number) => ({ from, to });
    expect(got[0]?.text).toBe(
      `Κοίτα \`${name}:3-9\`\`${name}:4-5\`\`${name}:7\`\`${name}\`\`untitled:1 2\` και πες`,
    );
    expect(got[0]?.brought).toEqual([
      { name: `${name}:3-9`, file: place, lines: lines(3, 9), text: `of ${said[0]}` },
      { name: `${name}:4-5`, file: place, lines: lines(4, 5), text: `of ${said[1]}` },
      { name: `${name}:7`, file: place, lines: lines(7, 7), text: `of ${said[2]}` },
      { name, file: place, lines: null, text: `of ${said[3]}` },
      { name: "untitled:1 2", file: null, like: "12", lines: null, text: `of ${said[4]}` },
    ]);
  });

  it("works in the folder with which its conversation was opened last", async () => {
    const got: string[] = [];
    wire = await wired({
      work: async ({ folder }) => {
        got.push(folder);
        return "end_turn";
      },
    });
    const sessionId = await wire.opens();
    await wire.says(sessionId, text("x"));
    const below = join(root, "κώδικας");
    await wire.asks("session/load", { sessionId, cwd: below, mcpServers: [] });
    await wire.says(sessionId, text("x"));
    expect(got).toEqual([root, below]);
  });

  it("that is cancelled says so, whatever the work says at its end", async () => {
    wire = await wired({
      work: ({ signal }) =>
        new Promise((done) => signal.addEventListener("abort", () => done("end_turn"))),
    });
    const sessionId = await wire.opens();
    const over = wire.says(sessionId, text("x"));
    const cancel = (id: string) =>
      wire.writes(
        JSON.stringify({ ...JSON_RPC, method: "session/cancel", params: { sessionId: id } }),
      );
    await cancel("session-of-nobody");
    await cancel(sessionId);
    expect(await over).toMatchObject({ result: { stopReason: "cancelled" } });
  });

  it("that fails says why in the words of its caller, and nothing else", async () => {
    wire = await wired({ work: () => Promise.reject(new Error("the secret of somebody")) });
    const said = await wire.says(await wire.opens(), text("x"));
    expect(said).toMatchObject({ error: { code: -32603, message: "it went wrong" } });
    expect(JSON.stringify(wire.heard)).not.toContain("somebody");
  });

  it("ends when the editor goes, and the server waits for that", async () => {
    let isOver = false;
    const begun = Promise.withResolvers<void>();
    wire = await wired({
      work: async ({ signal }) => {
        begun.resolve();
        await new Promise((done) => signal.addEventListener("abort", done));
        await new Promise((done) => setTimeout(done, 200));
        isOver = true;
        return "end_turn";
      },
    });
    const sessionId = await wire.opens();
    void wire.says(sessionId, text("x")).catch(() => undefined); // intentionally ignored: nobody is there to read it
    await begun.promise;
    await wire.ends();
    expect(await wire.server.closed).toBeNull();
    await wire.server.close();
    expect(isOver).toBe(true);
  });

  it("does not begin any more when the server closes, while another one comes to its end", async () => {
    const begun = Promise.withResolvers<void>();
    const over = Promise.withResolvers<void>();
    let works = 0;
    wire = await wired({
      work: async () => {
        works += 1;
        begun.resolve();
        await over.promise;
        return "end_turn";
      },
    });
    const [one, other] = [await wire.opens(), await wire.opens()];
    void wire.says(one, text("x")).catch(() => undefined); // intentionally ignored: the pipe can close before its answer
    await begun.promise;
    const closed = wire.server.close();
    expect(await wire.says(other, text("x"))).toMatchObject(badly("closing"));
    over.resolve();
    await closed;
    expect(works).toBe(1);
  });
});

describe("the mode of a conversation", () => {
  const names = (result: unknown) => {
    const { currentModeId, availableModes } = (result as { modes: Json }).modes as {
      readonly currentModeId: string;
      readonly availableModes: readonly { readonly id: string; readonly name: string }[];
    };
    return [currentModeId, ...availableModes.map(({ id, name }) => `${id}: ${name}`)];
  };
  const sets = (sessionId: string, modeId: unknown) =>
    wire.asks("session/set_mode", { sessionId, modeId });

  it("is the one that the person has given to the server, and the editor may choose one that may do less", async () => {
    const got: string[] = [];
    wire = await wired({
      words: WORDS.el,
      modes: ["accept-edits", "ask", "plan"],
      work: async ({ mode }) => {
        got.push(mode);
        return "end_turn";
      },
    });
    const { result } = await wire.asks("session/new", { cwd: root, mcpServers: [] });
    const all = ["accept-edits", "accept-edits: Αλλάζει αρχεία", "ask: Ρωτά πρώτα", "plan: Σχέδιο"];
    expect(names(result)).toEqual(all);
    const { sessionId } = result as { sessionId: string };
    await wire.says(sessionId, text("ένα"));
    expect(await sets(sessionId, "plan")).toMatchObject({ result: {} });
    await wire.says(sessionId, text("δύο"));
    await wire.says(sessionId, text("τρία"));
    // Another conversation has a mode of its own, and one that is opened again begins with the one of the person.
    await wire.says(await wire.opens(), text("ένα"));
    const loaded = await wire.asks("session/load", { sessionId, cwd: root, mcpServers: [] });
    expect(names(loaded.result)).toEqual(all);
    await wire.says(sessionId, text("τέσσερα"));
    expect(got).toEqual(["accept-edits", "plan", "plan", "accept-edits", "accept-edits"]);
  });

  it("is never one that may do more, nor one that nobody knows, and not another one in the middle of a run", async () => {
    const hold = Promise.withResolvers<void>();
    const got: string[] = [];
    wire = await wired({
      work: ({ mode }) => {
        got.push(mode);
        return hold.promise.then(() => "end_turn");
      },
    });
    const sessionId = await wire.opens();
    for (const mode of ["accept-edits", "worktree", "sandbox_eval", "", "constructor"])
      expect(await sets(sessionId, mode)).toMatchObject(badly("not offered"));
    expect(await sets("session-of-nobody", "plan")).toMatchObject(badly("load it first", -32002));
    const first = wire.says(sessionId, text("ένα"));
    // The editor would show a plan, and the run goes on with what it may do.
    expect(await sets(sessionId, "plan")).toMatchObject(badly("still running"));
    hold.resolve();
    await first;
    await wire.says(sessionId, text("δύο"));
    expect(got).toEqual(["ask", "ask"]);
  });
});

describe("the list of the conversations", () => {
  const one = {
    ...{ sessionId: "s-1", folder: "/x/κώδικας", changedAt: "2026-12-26T10:00:00Z" },
    title: "Φτιάξε\n το \u202eτεστ",
  };

  it("has the conversations of its caller, page by page, and only of a folder of the project", async () => {
    const asked: unknown[] = [];
    wire = await wired({
      list: async (wanted) => {
        asked.push(wanted);
        return { conversations: [one], next: wanted.cursor === null ? "s-1" : null };
      },
    });
    const first = await wire.asks("session/list", {});
    expect(first.result).toEqual({
      sessions: [
        {
          ...{ sessionId: "s-1", cwd: "/x/κώδικας", updatedAt: "2026-12-26T10:00:00Z" },
          title: "Φτιάξε το τεστ",
        },
      ],
      nextCursor: "s-1",
    });
    const place = join(root, "κώδικας");
    const second = await wire.asks("session/list", { cwd: place, cursor: "s-1" });
    expect(second.result).not.toHaveProperty("nextCursor");
    expect(await wire.asks("session/list", { cwd: base })).toMatchObject(badly("outside"));
    expect(asked).toEqual([
      { folder: null, cursor: null },
      { folder: place, cursor: "s-1" },
    ]);
  });

  it("says why there is none, in the words of its caller", async () => {
    wire = await wired({ list: () => Promise.reject(new Error("the secret of somebody")) });
    const said = await wire.asks("session/list", {});
    expect(said).toMatchObject({ error: { code: -32603, message: "it went wrong" } });
  });

  it("is told to the editor at the beginning", async () => {
    wire = new Wire();
    expect(await wire.asks("initialize", { protocolVersion: 1 })).toMatchObject({
      result: { agentCapabilities: { sessionCapabilities: { list: {} } } },
    });
  });
});

describe("what it shows", () => {
  const shown = async (options: Partial<AcpOptions>, mcpServers: readonly Json[] = []) => {
    wire = await wired(options);
    await wire.says(await wire.opens(root, mcpServers), text("x"));
    return wire.updates;
  };
  const question = {
    ...{ id: "a1", title: "Run it", toolClass: "shell", command: "approve ABCD" },
    text: "command  echo ```` && <!-- rm -rf . -->‮",
  };

  it("servers of the editor do not start, and the person reads which", async () => {
    const [first, ...rest] = await shown({}, [program]);
    expect(first).toMatchObject({ sessionUpdate: "agent_thought_chunk" });
    expect(JSON.stringify(first)).toContain("do not start here: tools");
    expect(JSON.stringify(first)).not.toContain("‮");
    expect(rest).toEqual([]);
    // Once is enough: the next prompt of the conversation does not say it again.
    const { sessionId } = (
      wire.heard.find(({ result }) => (result as Json)?.sessionId) as { result: Json }
    ).result;
    await wire.says(String(sessionId), text("y"));
    expect(wire.updates).toHaveLength(1);
  });

  it.each(["en", "el"] as const)("a question, whole, with one answer (%s)", async (language) => {
    const answers: (boolean | null)[] = [];
    const words = WORDS[language];
    const over = new AbortController();
    wire = await wired({
      words,
      work: async ({ editor, signal }) => {
        answers.push(await editor.ask(question, AbortSignal.any([signal, over.signal])));
        over.abort();
        return "end_turn";
      },
    });
    const sessionId = await wire.opens();
    const end = wire.says(sessionId, text("x"));
    const asked = await wire.hears(({ method }) => method === "session/request_permission");
    const { toolCall, options } = asked.params as { toolCall: Json; options: Json[] };
    expect(options).toEqual([{ optionId: "no", name: words.no, kind: "reject_once" }]);
    const said = JSON.stringify(toolCall.content);
    expect(said).toContain("`````text\\ncommand  echo ```` && <!-- rm -rf . -->\\n`````");
    expect(said).toContain(words.allowAt("approve ABCD"));
    expect(wire.updates[0]).toEqual({ sessionUpdate: "tool_call", ...toolCall });
    const no = { outcome: { outcome: "selected", optionId: "no" } };
    await wire.writes(JSON.stringify({ ...JSON_RPC, id: asked.id, result: no }));
    await end;
    expect(answers).toEqual([false]);
    expect(wire.updates.at(-1)).toMatchObject({ toolCallId: "question-a1", status: "failed" });
    expect(JSON.stringify(wire.updates.at(-1))).toContain(words.saidNo);
  });

  it.each([
    ["an answer that nobody has offered", { outcome: { outcome: "selected", optionId: "allow" } }],
    ["the name of an answer", { outcome: { outcome: "selected", optionId: "No, do not do this" } }],
    ["yes", { outcome: "approved" }],
    ["true", true],
    ["nothing", null],
    ["no words", { outcome: null }],
  ])("no yes for %s", async (_, result) => {
    const answers: (boolean | null)[] = [];
    wire = await wired({
      work: async ({ editor, signal }) => {
        answers.push(await editor.ask(question, signal));
        return "end_turn";
      },
    });
    const end = wire.says(await wire.opens(), text("x"));
    const asked = await wire.hears(({ method }) => method === "session/request_permission");
    await wire.writes(JSON.stringify({ ...JSON_RPC, id: asked.id, result }));
    await end;
    expect(answers).toEqual([null]);
  });

  it("a call without an end is closed, and a refused one that never began is there too", async () => {
    const event = (event_type: string, payload: Json) =>
      ({ run_id: "run-1", event_type, payload }) as never;
    const updates = await shown({
      work: async ({ editor }) => {
        const at = { turn: 1, call: 0, tool: "bash", tool_class: "shell" };
        expect(editor.show(event("tool_start", { ...at, summary: "sleep\n9‮" }))).toBe(true);
        expect(
          editor.show(event("tool_result", { ...at, call: 1, ok: false, code: "ERR_X" })),
        ).toBe(true);
        expect(editor.show(event("token_delta", { text: "ένα‮" }))).toBe(true);
        expect(editor.show(event("status", { phase: "retry", drop_text: true }))).toBe(false);
        return "end_turn";
      },
    });
    expect(updates).toEqual([
      expect.objectContaining({ toolCallId: "run-1/1/0", kind: "execute", status: "in_progress" }),
      expect.objectContaining({ toolCallId: "run-1/1/1", title: "bash", status: "failed" }),
      expect.objectContaining({ content: text("ένα") }),
      expect.objectContaining({ content: text(`\n\n*${WORDS.en.onceMore}*\n\n`) }),
      expect.objectContaining({ toolCallId: "run-1/1/0", status: "failed" }),
    ]);
    expect(JSON.stringify(updates)).not.toContain("‮");
  });

  it("a text with more signs of a fence than one call can take, and a run does not end by it", async () => {
    const long = `${"` ".repeat(200_000)}\n\`\`\`\`\`\n`;
    const end: string[] = [];
    await shown({
      work: async ({ editor }) => {
        editor.note(long);
        end.push("written");
        return "end_turn";
      },
    });
    expect(end).toEqual(["written"]);
    const body = (wire.updates[0] as { content: { text: string } }).content.text;
    expect(body.startsWith("``````text\n")).toBe(true);
    expect(body.trimEnd().endsWith("\n``````")).toBe(true);
  });

  it("every sentence in both languages", () => {
    const said = (words: object): string[] =>
      Object.entries(words).flatMap(([name, word]) => {
        if (typeof word === "object") return said(word as object).map((one) => `${name} ${one}`);
        return [
          `${name}: ${typeof word === "string" ? word : (word as (x: string) => string)("x")}`,
        ];
      });
    const names = (all: string[]) => all.map((one) => one.split(":")[0]);
    expect(names(said(WORDS.el))).toEqual(names(said(WORDS.en)));
    for (const word of said(WORDS.el)) expect(word).toMatch(/: .*[α-ωάέήίόύώ]{3}/);
  });
});
