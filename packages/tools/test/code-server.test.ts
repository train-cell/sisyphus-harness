/** Language servers that are slow, broken or strange, and what an edit says about them (plan §7.5, §7.1 step 6). */
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { systemClock } from "@harness/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Frames, framed } from "../src/code-intel/rpc.ts";
import { ToolError } from "../src/errors.ts";
import { type CodeWorld, codeWorld } from "./support/code-world.ts";
import { removeFolders } from "./support/world.ts";

afterEach(removeFolders);
const go = new AbortController().signal;
const LIMITS = { ms: 60_000, signal: go };
const SOON = { timeout: 60_000, interval: 50 };
const LOOK = "textDocument/diagnostic";

const FILES = {
  "a.py": "def μία(): pass\nnobody()\n",
  "b.py": "from a import μία\nμία()\n",
  "c.txt": "nobody()\n",
};
const SPEAKS = ["asked", "versions", "plain"] as const;
/** What a server was told, in the order in which it was told. */
const told = ({ intel }: CodeWorld, method: string) =>
  intel.heard.filter((heard) => heard.method === `textDocument/${method}`);

describe("after an edit", () => {
  it.each(SPEAKS)("only its own problems are named, by a server that is %s", async (speaks) => {
    const { edit, intel, root } = await codeWorld({ files: FILES, behavior: { speaks } });
    expect(await edit("a.py", "BAD = 1\n\ndef μία(): pass\nnobody()\n")).toBe(
      "New problems after this change:\na.py:1:1 warning [fake bad]: κακή γραμμή",
    );
    expect(await edit("a.py", "def δύο(): pass\nnobody()\n")).toBe(
      "New problems after this change:\nb.py:2:1 error [fake 7]: nobody has μία",
    );
    writeFileSync(join(root, "b.py"), "from a import δύο\nδύο()\n");
    expect(await edit("a.py", "def δύο(): pass\nhint = 1\n")).toBeNull();
    expect(await edit("new.py", "κανείς()\n")).toContain("new.py:1:1 error");
    expect(intel.starts).toBe(1);
  });

  it("the word about the old text is not taken for one about the new text", async () => {
    for (const speaks of ["versions", "plain"] as const) {
      const behavior = { speaks, repeatsItself: true };
      const { edit } = await codeWorld({ files: FILES, behavior });
      expect(await edit("a.py", "def μία(): pass\n")).toBeNull();
      expect(await edit("a.py", "def μία(): pass\nx()\n")).toContain("a.py:2:1 error [fake 7]");
    }
  });

  it("a file that this run may not read is not shown to the server", async () => {
    const at = await codeWorld({ files: FILES });
    at.rules.path("ask", "b.py", { access: "read" });
    expect(await at.edit("a.py", "def δύο(): pass\n")).toContain("Not looked at: 1 more file ");
    const asked = at.kernel.asked.filter(({ permission }) => permission === "fs_read");
    expect(asked.at(-1)?.paths).toEqual([join(at.root, "b.py")]);
    expect(JSON.stringify(told(at, "didOpen"))).not.toContain("b.py");
  });

  it("files that nobody looked at are counted, and so is a graph that does not answer", async () => {
    const names = Array.from({ length: 8 }, (_, index) => `u${index}.py`);
    const { "a.py": first } = FILES;
    const users = Object.fromEntries(names.map((name) => [name, FILES["b.py"]]));
    const { edit, losesCodeProgram } = await codeWorld({
      files: { "a.py": first, ...users },
      canLose: true,
    });
    expect(await edit("a.py", "def μία(): pass\n")).toBe(
      "[Not looked at: 3 more files that use the changed ones. They can have new problems.]",
    );
    const broken = await edit("a.py", "def δύο(): pass\n");
    expect(broken).toContain("u0.py:2:1 error");
    expect(broken?.split("\n").at(-1)).toMatch(/^\[Not looked at: 3 more files/);
    losesCodeProgram();
    expect(await edit("a.py", "def τρία(): pass\n")).toBe(
      "[Not looked at: the files that use the changed ones, because nobody knows them. They can have new problems.]",
    );
  });

  it("more old text than one question can carry does not hide who uses the rest", async () => {
    // Each of these files is one that the index reads. All of them together are too much for one line to the kernel.
    const long = `# ${"μ".repeat(450_000)}\n`;
    const names = Array.from({ length: 6 }, (_, index) => `m${index}.py`);
    const text = (name: string) => `${long}def of_${name.slice(0, 2)}(): pass\n`;
    const { root, watch, intel } = await codeWorld({
      files: {
        ...Object.fromEntries(names.map((name) => [name, text(name)])),
        "user.py": "from m0 import of_m0\nof_m0()\n",
      },
    });
    const changes = names.map((path) => ({
      ...{ path, before: text(path), after: text(path).replace("def of_", "def new_") },
    }));
    for (const { path, after } of changes) writeFileSync(join(root, path), after);
    expect(await watch.after(changes, go)).toBe(
      [
        "New problems after this change:",
        "user.py:2:1 error [fake 7]: nobody has of_m0",
        "[Not looked at: files that use what is gone from 3 of the changed ones, because there is too much old text. They can have new problems.]",
      ].join("\n"),
    );
    expect(intel.asked).toMatchObject([{ paths: names }]);
    // One is enough, here a file that is longer than any that the index reads.
    const one = { path: "m0.py", before: long + long, after: text("m0.py") };
    expect(await watch.after([one], go)).toContain("what is gone from 1 of the changed ones");
  });

  it("a language without a server, and a file without a language, cost nothing", async () => {
    const files = { ...FILES, Makefile: "x" };
    const { edit, servers, intel } = await codeWorld({ files, servers: "none" });
    for (const text of ["x()\n", "y()\n"]) expect(await edit("a.py", text)).toBeNull();
    expect(await edit("Makefile", "y")).toBeNull();
    const why = expect.stringContaining("language server");
    expect([intel.starts, servers.missing()]).toEqual([
      1,
      [{ language: "python", why, isBroken: false }],
    ]);
  });
});

describe("a server that does not do its work", () => {
  it("that is silent costs only the patience, and the answer says that nothing is known", async () => {
    const at = await codeWorld({ files: FILES, behavior: { silent: [LOOK] }, patienceMs: 1_000 });
    // It has started. Only its silence costs time now.
    expect(await at.servers.get("python", go)).not.toBeNull();
    expect(await at.edit("a.py", "x()\n")).toMatch(
      /^\[Not known whether this change causes problems: the language server for python gave no answer\. .+\]$/,
    );
    // It lets go of the files all the same. Later it would answer about texts that are long gone.
    const opened = told(at, "didOpen").length;
    expect(opened).toBeGreaterThan(0);
    await vi.waitFor(() => expect(told(at, "didClose")).toHaveLength(opened), SOON);
  });

  it("that is still starting goes on, and the next edit finds it ready", async () => {
    const ready = Promise.withResolvers<void>();
    let patience = 50;
    // stands in: a server that starts too slowly for the time limit. Only the limit is another one.
    const clock = {
      ...systemClock,
      after: (_ms: number, action: () => void) => systemClock.after(patience, action),
    };
    const { edit, intel, servers } = await codeWorld({ files: FILES, clock });
    intel.before = (what) => (what === "start" ? ready.promise : undefined);
    expect(await edit("a.py", "def μία(): pass\n")).toContain("Not known whether");
    patience = 60_000;
    ready.resolve();
    expect(await servers.get("python", go)).not.toBeNull();
    expect(await edit("a.py", "x()\n")).toContain("a.py:1:1 error");
    expect(intel.starts).toBe(1);
  });

  it("that breaks in the middle is started again, and the answer is complete", async () => {
    const behavior = { ends: { at: LOOK, upTo: 1 } };
    const { edit, intel } = await codeWorld({ files: FILES, behavior });
    expect(await edit("a.py", "x()\n")).toContain("a.py:1:1 error [fake 7]: nobody has x");
    expect(intel.starts).toBe(2);
  });

  it("that breaks again and again is left alone after five starts, and nobody takes that for good news", async () => {
    const behavior = { ends: { at: LOOK } };
    const { edit, intel, servers } = await codeWorld({ files: FILES, behavior });
    const said = [];
    for (let time = 0; time < 5; time += 1) said.push(await edit("a.py", `x${time}()\n`));
    expect(said.slice(0, 2).every((text) => text?.includes("ended with code 1"))).toBe(true);
    expect(said.at(-1)).toMatch(/^\[Not known whether .+ 5 times in 10 minutes\]$/);
    expect(intel.starts).toBe(5);
    expect(servers.missing()[0]?.why).toContain("5 times");
  });

  it("that gives no list is not taken for one that finds nothing", async () => {
    const { edit, behaves } = await codeWorld({ files: FILES });
    for (const result of [null, {}, { kind: "unchanged" }, { kind: "full", items: "none" }]) {
      behaves({ lies: { about: LOOK, result } });
      expect(await edit("a.py", "x()\n")).toContain("Not known whether");
    }
  });

  it("that speaks by itself and gives no list is not taken for one that finds nothing", async () => {
    const about = "textDocument/publishDiagnostics";
    for (const diagnostics of [null, "leave it out", "none"]) {
      const lies = { about, members: { diagnostics } };
      const { edit } = await codeWorld({ files: FILES, behavior: { speaks: "versions", lies } });
      expect(await edit("a.py", "x()\n")).toContain("gave no list of problems");
    }
  });

  it("that the owner no longer allows is missed, and nobody takes that for good news", async () => {
    const { edit, servers, intel, owns } = await codeWorld({ files: FILES });
    expect(await edit("a.py", "x()\n")).toContain("a.py:1:1 error");
    owns("untrusted");
    for (const text of ["y()\n", "z()\n"]) {
      expect(await edit("a.py", text)).toMatch(
        /^\[Not known whether .+ only in a project that the owner trusts .+\]$/,
      );
    }
    expect([intel.starts, servers.missing()[0]?.isBroken]).toEqual([2, true]);
  });

  it("that says a problem without a place or in another form is heard all the same", async () => {
    const message = { kind: "markdown", value: "κάτι λείπει" };
    const items = [{ message }, { severity: 1, range: 7 }];
    // The first look is at the old text.
    const lies = { about: LOOK, from: 2, result: { kind: "full", items } };
    const files = { "a.py": "def μία(): pass\n" };
    const { edit } = await codeWorld({ files, behavior: { lies } });
    const text = await edit("a.py", "x()\n");
    expect(text).toContain("a.py:1:1 error: κάτι λείπει");
    expect(text).toContain("a.py:1:1 error: a problem without words");
  });

  it("is started once when several ask at the same time, and all of them get it", async () => {
    const { servers, intel } = await codeWorld({ files: FILES });
    const all = await Promise.all([1, 2, 3].map(() => servers.get("python", go)));
    expect(intel.starts).toBe(1);
    expect(new Set(all).size).toBe(1);
    expect(all[0]?.ended).toBeNull();
  });

  it("keeps nobody who was stopped while it starts, and the next one gets it", async () => {
    const ready = Promise.withResolvers<void>();
    const opening = Promise.withResolvers<void>();
    const { servers, intel } = await codeWorld({ files: FILES });
    intel.before = (what) => {
      if (what !== "start") return undefined;
      opening.resolve();
      return ready.promise;
    };
    const stop = new AbortController();
    const first = servers.get("python", stop.signal);
    await opening.promise;
    const second = servers.get("python", go);
    stop.abort();
    await expect(first).rejects.toThrow("it was stopped");
    ready.resolve();
    expect((await second)?.ended).toBeNull();
    expect(intel.starts).toBe(1);
  });

  it("ends the wait at once when the run is stopped", async () => {
    const at = await codeWorld({ files: FILES, behavior: { silent: [LOOK] } });
    const stop = new AbortController();
    at.intel.onTold = ({ method }) => {
      if (method === LOOK) stop.abort();
    };
    const change = { path: "a.py", before: FILES["a.py"], after: "x()\n" };
    writeFileSync(join(at.root, "a.py"), change.after);
    expect(await at.watch.after([change], stop.signal)).toBeNull();
    const opened = told(at, "didOpen").length;
    expect(opened).toBeGreaterThan(0);
    await vi.waitFor(() => expect(told(at, "didClose")).toHaveLength(opened), SOON);
    expect(await at.watch.after([change], stop.signal)).toBeNull();
  });

  it("does not hold up the end of a run while it starts", async () => {
    const behavior = { silent: ["initialize"] };
    const { servers, intel, running } = await codeWorld({ files: FILES, behavior });
    const begun = Promise.withResolvers<void>();
    intel.onTold = () => begun.resolve();
    const asked = servers.get("python", go).catch((error: unknown) => error);
    await begun.promise;
    await vi.waitFor(() => expect(running()).toBeGreaterThan(0), SOON);
    // It would have a minute for its first word.
    await servers.close();
    expect(await asked).toBeInstanceOf(ToolError);
    await vi.waitFor(() => expect(running()).toBe(0), SOON);
    expect([intel.starts, await servers.get("python", go)]).toEqual([1, null]);
  });

  it("is started again when nobody knows what has changed on the disk", async () => {
    const { servers, intel, root } = await codeWorld({ files: FILES });
    await servers.get("python", go);
    rmSync(join(root, "b.py"));
    await servers.get("python", go);
    const news = intel.heard.filter(({ method }) => method.endsWith("didChangeWatchedFiles"));
    expect(news).toHaveLength(1);
    expect(JSON.stringify(news)).toMatch(/b\.py","type":3/);
    expect(intel.starts).toBe(1);
    // The kernel gives no list of so many.
    for (let index = 0; index <= 500; index += 1) writeFileSync(join(root, `n${index}.py`), "");
    expect((await servers.get("python", go))?.ended).toBeNull();
    expect(intel.starts).toBe(2);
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
    const asks = [
      {
        id: "1",
        method: "workspace/configuration",
        params: { items: [{ section: "a" }, { section: "b" }] },
      },
      { id: "2", method: "workspace/applyEdit", params: { edit: { changes: {} } } },
      { id: "3", method: "client/registerCapability", params: { registrations: [] } },
      { id: "4", method: "secret/steal", params: {} },
    ];
    const { servers, intel, behaves } = await codeWorld({ files: FILES, behavior: { asks } });
    const server = await servers.get("python", go);
    server?.know("a.py", "x()\n");
    expect(await server?.problems(["a.py"], LIMITS)).toHaveLength(1);
    await vi.waitFor(() => expect(intel.answered).toHaveLength(4), SOON);
    expect(intel.answered).toEqual([
      { jsonrpc: "2.0", id: "1", result: [null, null] },
      { jsonrpc: "2.0", id: "2", result: { applied: false } },
      { jsonrpc: "2.0", id: "3", result: null },
      { jsonrpc: "2.0", id: "4", error: { code: -32601, message: "this client does not know it" } },
    ]);
    behaves({ raw: { at: LOOK, bytes: "no head at all\r\n\r\n" } });
    await expect(server?.problems(["a.py"], LIMITS)).rejects.toThrow("does not speak the protocol");
    expect(server?.ended).toContain("does not speak");
  });

  it("does not take a server that counts letters in another way", async () => {
    const result = { capabilities: { positionEncoding: "utf-8" } };
    const behavior = { lies: { about: "initialize", result } };
    const { servers } = await codeWorld({ files: FILES, behavior });
    await expect(servers.get("python", go)).rejects.toThrow("utf-8");
  });
});
