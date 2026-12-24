/** Language servers that are slow, broken or strange, and what an edit says about them (plan §7.5, §7.1 step 6). */
import { join } from "node:path";
import type { JsonValue } from "@harness/protocol";
import { type Clock, systemClock } from "@harness/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CodeAccess } from "../src/code-intel/access.ts";
import { LanguageServer } from "../src/code-intel/language-server.ts";
import { Frames, framed } from "../src/code-intel/rpc.ts";
import { LanguageServers } from "../src/code-intel/servers.ts";
import { DiagnosticsWatch } from "../src/code-intel/watch.ts";
import { ToolError } from "../src/errors.ts";
import type { Change } from "../src/files/edit-watch.ts";
import { type FakeOptions, FakeServer } from "./support/fake-server.ts";
import { ALLOWS, contractFor, denies, folderWith, removeFolders } from "./support/world.ts";

afterEach(removeFolders);
const go = new AbortController().signal;
const LIMITS = { ms: 60_000, signal: go };

interface World {
  readonly watch: DiagnosticsWatch;
  readonly servers: LanguageServers;
  readonly started: FakeServer[];
  readonly asked: string[];
  readonly disk: Map<string, string>;
  /** An edit: the file has its new content already when the watch hears of it. */
  edit(path: string, after: string, signal?: AbortSignal): Promise<string | null>;
}

interface WorldOptions extends Partial<Omit<FakeOptions, "root" | "disk">> {
  readonly files: Readonly<Record<string, string>>;
  readonly users?: readonly string[];
  readonly patienceMs?: number;
  readonly clock?: Clock;
  readonly open?: (language: string, made: () => FakeServer) => Promise<FakeServer>;
  readonly changes?: CodeAccess["changes"];
  readonly impact?: CodeAccess["impact"];
  readonly denied?: string;
}

function world(options: WorldOptions): World {
  const { files, users = [], patienceMs = 60_000, open, denied, clock, ...rest } = options;
  const root = folderWith(files);
  const disk = new Map(Object.entries(files));
  const started: FakeServer[] = [];
  const asked: string[] = [];
  const make = () => {
    const server = new FakeServer({ ...rest, root, disk });
    started.push(server);
    return server;
  };
  let mark = 0;
  const code = {
    openServer: async (language: string) => (open === undefined ? make() : open(language, make)),
    changes:
      options.changes ??
      (async () => {
        mark += 1;
        return { mark: String(mark), is_known: mark > 1, files: [] };
      }),
    impact:
      options.impact ??
      (async () => ({
        asked: [],
        callers: users.map((path) => ({
          path,
          symbol: "",
          kind: null,
          line: 1,
          hop: 1,
          is_sure: true,
        })),
        tests: [],
        more_test_files: [],
        ...{ is_complete: true, gaps: [], gap_count: 0, is_cut: false },
      })),
  };
  const kernel = {
    check: async ({ paths }: { paths?: string[] }) => {
      asked.push(...(paths ?? []));
      return paths?.[0] === join(root, denied ?? "-") ? denies() : ALLOWS;
    },
  };
  const servers = new LanguageServers(code, root);
  const watch = new DiagnosticsWatch({
    contract: contractFor(root),
    kernel: kernel as never,
    code,
    servers,
    patienceMs,
    ...(clock === undefined ? {} : { clock }),
  });
  return {
    ...{ watch, servers, started, asked, disk },
    edit: (path, after, signal = go) => {
      const change: Change = { path, before: disk.get(path) ?? null, after };
      disk.set(path, after);
      return watch.after([change], signal);
    },
  };
}

const FILES = { "a.fake": "def μία\nuse nobody\n", "b.fake": "use μία\n", "c.txt": "use nobody\n" };
const SPEAKS = ["asked", "versions", "plain"] as const;

describe("after an edit", () => {
  it.each(SPEAKS)("only its own problems are named, by a server that is %s", async (speaks) => {
    const { edit, started, disk } = world({ files: FILES, users: ["b.fake"], speaks });
    expect(await edit("a.fake", "BAD\n\ndef μία\nuse nobody\n")).toBe(
      "New problems after this change:\na.fake:1:1 warning [fake bad]: κακή γραμμή",
    );
    expect(await edit("a.fake", "def δύο\nuse nobody\n")).toBe(
      "New problems after this change:\nb.fake:1:1 error [fake 7]: nobody has μία",
    );
    disk.set("b.fake", "use δύο\n");
    expect(await edit("a.fake", "def δύο\nhint\n")).toBeNull();
    expect(await edit("new.fake", "use κανείς\n")).toContain("new.fake:1:1 error");
    expect(started).toHaveLength(1);
  });

  it("the word about the old text is not taken for one about the new text", async () => {
    for (const speaks of ["versions", "plain"] as const) {
      const { edit } = world({ files: FILES, speaks, repeatsItself: true });
      expect(await edit("a.fake", "def μία\n")).toBeNull();
      expect(await edit("a.fake", "def μία\nuse x\n")).toContain("a.fake:2:1 error [fake 7]");
    }
  });

  it("a file that this run may not read is not shown to the server", async () => {
    const { edit, started, asked } = world({ files: FILES, users: ["b.fake"], denied: "b.fake" });
    expect(await edit("a.fake", "def δύο\n")).toContain("Not looked at: 1 more file ");
    expect(asked).toHaveLength(1);
    const opened =
      started[0]?.heard.filter(({ method }) => method === "textDocument/didOpen") ?? [];
    expect(JSON.stringify(opened)).not.toContain("b.fake");
  });

  it("files that nobody looked at are counted, and so is a graph that does not answer", async () => {
    const names = Array.from({ length: 8 }, (_, index) => `u${index}.fake`);
    const files = { ...FILES, ...Object.fromEntries(names.map((name) => [name, "use μία\n"])) };
    const many = world({ files, users: names });
    expect(await many.edit("a.fake", "def μία\n")).toBe(
      "[Not looked at: 3 more files that use the changed ones. They can have new problems.]",
    );
    const broken = await many.edit("a.fake", "def δύο\n");
    expect(broken).toContain("u0.fake:1:1 error");
    expect(broken?.split("\n").at(-1)).toMatch(/^\[Not looked at: 3 more files/);
    const closed = world({ files, users: ["b.fake"], denied: "b.fake" });
    expect(await closed.edit("a.fake", "def δύο\n")).toContain("Not looked at: 1 more file ");
    const blind = world({ files, impact: () => Promise.reject(new Error("no graph")) });
    expect(await blind.edit("a.fake", "def δύο\n")).toBe(
      "[Not looked at: the files that use the changed ones, because nobody knows them. They can have new problems.]",
    );
  });

  it("a language without a server, and a file without a language, cost nothing", async () => {
    let tries = 0;
    const { edit, servers } = world({
      files: { ...FILES, Makefile: "x" },
      open: async (language) => {
        tries += 1;
        throw new ToolError("ERR_NOT_FOUND", `nothing for ${language}`, "none");
      },
    });
    for (const text of ["use x\n", "use y\n"]) expect(await edit("a.fake", text)).toBeNull();
    expect(await edit("Makefile", "y")).toBeNull();
    expect([tries, servers.missing()]).toEqual([
      1,
      [{ language: "fake", why: "nothing for fake", isBroken: false }],
    ]);
  });
});

describe("a server that does not do its work", () => {
  it("that is silent costs only the patience, and the answer says that nothing is known", async () => {
    const silent = {
      on: (method: string) => (method.endsWith("diagnostic") ? "silent" : undefined),
    } as const;
    const { edit, started } = world({ files: FILES, patienceMs: 50, ...silent });
    expect(await edit("a.fake", "use x\n")).toMatch(
      /^\[Not known whether this change causes problems: the language server for fake gave no answer\. .+\]$/,
    );
    // It lets go of the files all the same. Later it would answer about texts that are long gone.
    await vi.waitFor(() => expect(started[0]?.open).toEqual([]), 60_000);
    expect(started[0]?.heard.some(({ method }) => method.endsWith("didOpen"))).toBe(true);
  });

  it("that is still starting goes on, and the next edit finds it ready", async () => {
    const ready = Promise.withResolvers<void>();
    let patience = 50;
    const { edit, started, servers } = world({
      files: FILES,
      clock: { ...systemClock, after: (_ms, action) => systemClock.after(patience, action) },
      open: async (_language, make) => {
        await ready.promise;
        return make();
      },
    });
    expect(await edit("a.fake", "def μία\n")).toContain("Not known whether");
    ready.resolve();
    patience = 60_000;
    expect(await servers.get("fake", go)).not.toBeNull();
    expect(await edit("a.fake", "use x\n")).toContain("a.fake:1:1 error");
    expect(started).toHaveLength(1);
  });

  it("that breaks in the middle is started again, and the answer is complete", async () => {
    let broken = 0;
    const once = (method: string) => {
      if (method !== "textDocument/diagnostic" || broken > 0) return undefined;
      broken += 1;
      return "dead" as const;
    };
    const { edit, started } = world({ files: FILES, on: once });
    expect(await edit("a.fake", "use x\n")).toContain("a.fake:1:1 error [fake 7]: nobody has x");
    expect(started).toHaveLength(2);
  });

  it("that breaks again and again is left alone after five starts, and nobody takes that for good news", async () => {
    const dead = (method: string) => (method === "textDocument/diagnostic" ? "dead" : undefined);
    const { edit, started, servers } = world({ files: FILES, on: dead as never });
    const said = [];
    for (let time = 0; time < 5; time += 1) said.push(await edit("a.fake", `use x${time}\n`));
    expect(said.slice(0, 2).every((text) => text?.includes("it broke"))).toBe(true);
    expect(said.at(-1)).toMatch(/^\[Not known whether .+ 5 times in 10 minutes\]$/);
    expect(started).toHaveLength(5);
    expect(servers.missing()[0]?.why).toContain("5 times");
  });

  it("that gives no list is not taken for one that finds nothing", async () => {
    for (const nothing of [null, {}, { kind: "unchanged" }, { kind: "full", items: "none" }]) {
      const lies = (method: string, truth: JsonValue) =>
        method === "textDocument/diagnostic" ? nothing : truth;
      const { edit } = world({ files: FILES, lies });
      expect(await edit("a.fake", "use x\n")).toContain("Not known whether");
    }
  });

  it("that speaks by itself and gives no list is not taken for one that finds nothing", async () => {
    for (const nothing of [{ diagnostics: null }, {}, { diagnostics: "none" }]) {
      const lies = (method: string, truth: JsonValue) => {
        if (!method.endsWith("publishDiagnostics")) return truth;
        const { diagnostics: _none, ...about } = truth as Record<string, JsonValue>;
        return { ...about, ...nothing };
      };
      const { edit } = world({ files: FILES, speaks: "versions", lies });
      expect(await edit("a.fake", "use x\n")).toContain("gave no list of problems");
    }
  });

  it("that the owner no longer allows is missed, and nobody takes that for good news", async () => {
    let starts = 0;
    const { edit, servers } = world({
      files: FILES,
      open: async (_language, make) => {
        starts += 1;
        if (starts === 1) return make();
        throw new ToolError("ERR_FOLDER_UNTRUSTED", "the owner does not trust this folder", "none");
      },
      on: (method, count) => (method.endsWith("diagnostic") && count > 2 ? "dead" : undefined),
    });
    expect(await edit("a.fake", "use x\n")).toContain("a.fake:1:1 error");
    for (const text of ["use y\n", "use z\n"]) {
      expect(await edit("a.fake", text)).toMatch(
        /^\[Not known whether .+ does not trust this folder\]$/,
      );
    }
    expect([starts, servers.missing()[0]?.isBroken]).toEqual([2, true]);
  });

  it("that says a problem without a place or in another form is heard all the same", async () => {
    const message = { kind: "markdown", value: "κάτι λείπει" };
    const items = [{ message }, { severity: 1, range: 7 }];
    let looks = 0;
    const lies = (method: string, truth: JsonValue) => {
      if (method !== "textDocument/diagnostic") return truth;
      looks += 1;
      return { kind: "full", items: looks === 1 ? [] : items };
    };
    const text = await world({ files: FILES, lies }).edit("a.fake", "use x\n");
    expect(text).toContain("a.fake:1:1 error: κάτι λείπει");
    expect(text).toContain("a.fake:1:1 error: a problem without words");
  });

  it("is started once when several ask at the same time, and all of them get it", async () => {
    const { servers, started } = world({ files: FILES });
    const all = await Promise.all([1, 2, 3].map(() => servers.get("fake", go)));
    expect(started).toHaveLength(1);
    expect(new Set(all).size).toBe(1);
    expect(all[0]?.ended).toBeNull();
  });

  it("keeps nobody who was stopped while it starts, and the next one gets it", async () => {
    const ready = Promise.withResolvers<void>();
    const opening = Promise.withResolvers<void>();
    const { servers, started } = world({
      files: FILES,
      open: async (_language, make) => {
        opening.resolve();
        await ready.promise;
        return make();
      },
    });
    const stop = new AbortController();
    const first = servers.get("fake", stop.signal);
    await opening.promise;
    const second = servers.get("fake", go);
    stop.abort();
    await expect(first).rejects.toThrow("it was stopped");
    ready.resolve();
    expect((await second)?.ended).toBeNull();
    expect(started).toHaveLength(1);
  });

  it("ends the wait at once when the run is stopped", async () => {
    const stop = new AbortController();
    const asked = Promise.withResolvers<void>();
    const { edit, started } = world({
      files: FILES,
      on: (method) => {
        if (!method.endsWith("diagnostic")) return undefined;
        asked.resolve();
        return "silent";
      },
    });
    const work = edit("a.fake", "use x\n", stop.signal);
    await asked.promise;
    stop.abort();
    expect(await work).toBeNull();
    await vi.waitFor(() => expect(started[0]?.open).toEqual([]), 60_000);
    expect(await edit("a.fake", "use y\n", stop.signal)).toBeNull();
  });

  it("does not hold up the end of a run while it starts", async () => {
    const opened = Promise.withResolvers<void>();
    const { servers, started } = world({
      files: FILES,
      open: async (_language, make) => {
        opened.resolve();
        return make();
      },
      on: () => "silent",
    });
    const asked = servers.get("fake", go).catch((error: unknown) => error);
    await opened.promise;
    // It would have a minute for its first word.
    await servers.close();
    expect(await asked).toBeInstanceOf(ToolError);
    expect([started.length, started[0]?.isEnded, await servers.get("fake", go)]).toEqual([
      1,
      true,
      null,
    ]);
  });

  it("is started again when nobody knows what has changed on the disk", async () => {
    let looks = 0;
    const changes = async () => {
      looks += 1;
      return {
        mark: String(looks),
        is_known: looks !== 3,
        files: [{ path: "b.fake", fate: "gone" }],
      };
    };
    const { servers, started } = world({ files: FILES, changes });
    for (let time = 0; time < 3; time += 1) await servers.get("fake", go);
    expect(started).toHaveLength(2);
    const told = started[0]?.heard.filter(({ method }) => method.endsWith("didChangeWatchedFiles"));
    expect(told).toHaveLength(1);
    expect(JSON.stringify(told)).toMatch(/b\.fake","type":3/);
  });
});

describe("the conversation", () => {
  it("puts messages together from any pieces, and lets go of a stream without form", () => {
    const messages = [{ a: "καλημέρα 🌞" }, { b: [1, 2] }, {}];
    const bytes = Buffer.concat(messages.map((message) => framed(message)));
    for (const size of [1, 2, 3, 7, 1_000]) {
      const frames = new Frames();
      const found = [];
      for (let at = 0; at < bytes.length; at += size) {
        found.push(...frames.add(bytes.subarray(at, at + size)));
      }
      expect(found).toEqual(messages);
    }
    const typed = Buffer.from(
      "Content-Type: x\r\ncontent-length: 2\r\n\r\n{}Content-Length: 1\r\n\r\n{",
    );
    expect(new Frames().add(typed)).toEqual([{}]);
    for (const wrong of ["hello\r\n\r\n", "x".repeat(5_000), "Content-Length: 99999999\r\n\r\n"]) {
      expect(() => new Frames().add(Buffer.from(wrong))).toThrow("does not speak the protocol");
    }
  });

  it("answers the questions of a server, and gives it no right to change anything", async () => {
    const root = folderWith(FILES);
    const fake = new FakeServer({ root, disk: new Map() });
    const server = await LanguageServer.start(fake, root);
    fake.ask("1", "workspace/configuration", { items: [{ section: "a" }, { section: "b" }] });
    fake.ask("2", "workspace/applyEdit", { edit: { changes: {} } });
    fake.ask("3", "client/registerCapability", { registrations: [] });
    fake.ask("4", "secret/steal", {});
    server.know("a.fake", "use x\n");
    expect(await server.problems(["a.fake"], LIMITS)).toHaveLength(1);
    expect(fake.answers).toEqual([
      { jsonrpc: "2.0", id: "1", result: [null, null] },
      { jsonrpc: "2.0", id: "2", result: { applied: false } },
      { jsonrpc: "2.0", id: "3", result: null },
      { jsonrpc: "2.0", id: "4", error: { code: -32601, message: "this client does not know it" } },
    ]);
    fake.raw(Buffer.from("no head at all\r\n\r\n"));
    await expect(server.problems(["a.fake"], LIMITS)).rejects.toThrow(
      "does not speak the protocol",
    );
    expect(server.ended).toContain("does not speak");
  });

  it("does not take a server that counts letters in another way", async () => {
    const root = folderWith(FILES);
    const fake = new FakeServer({ root, disk: new Map(), on: () => "silent" });
    const start = LanguageServer.start(fake, root);
    fake.raw(framed({ id: 1, result: { capabilities: { positionEncoding: "utf-8" } } }));
    await expect(start).rejects.toThrow("utf-8");
  });
});
