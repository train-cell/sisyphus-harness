/** `read` gives the text of a document. Its reader is the real program behind its real wall, and the documents are put together by its own tests. */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { DocumentReader } from "../src/files/document.ts";
import { withDocumentCache } from "../src/files/document-cache.ts";
import { documentsBy } from "../src/files/document-program.ts";
import { ALL_OFF } from "../src/settings.ts";
import { removeFolders, world } from "./support/world.ts";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../../..");
const PYTHON = join(ROOT, ".venv/bin/python");
const documents = documentsBy([PYTHON, "-I", "-B", "-m", "harness_documents"]);

afterEach(removeFolders);

/** What `python/tests/harness_documents/office.py` makes of these words. */
function made(words: string): Buffer {
  const program = `import sys; sys.path.insert(0, "python"); from tests.harness_documents.office import *; sys.stdout.buffer.write(${words})`;
  const done = spawnSync(PYTHON, ["-B", "-c", program], { cwd: ROOT, maxBuffer: 64 << 20 });
  if (done.status !== 0) throw new Error(done.stderr.toString("utf8"));
  return done.stdout;
}

describe("a document", () => {
  it("is read as its text, in pages, and nobody can edit it by a line of that", async () => {
    const at = await world({ documents, settings: { ...ALL_OFF, outputBytes: 4_000 } });
    const letter = made(
      'docx("".join(paragraph(run(f"γραμμή {number}")) for number in range(1, 401)))',
    );
    writeFileSync(join(at.root, "έκθεση.docx"), letter);
    const shown: string[] = [];
    for (let from: number | null = 1; from !== null; ) {
      const { ok, text } = await at.call("read", { path: "έκθεση.docx", from });
      expect(ok, text).toBe(true);
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(4_000);
      expect(text).toContain("[the text of a document: only a command can change the file]");
      expect(text).not.toContain("digest");
      shown.push(...text.split("\n").flatMap((line) => /^\d+\|(.*)$/.exec(line)?.[1] ?? []));
      const next = /\[more: read from (\d+)\]/.exec(text)?.[1];
      from = next === undefined ? null : Number(next);
    }
    expect(shown).toEqual(Array.from({ length: 400 }, (_, n) => `γραμμή ${n + 1}`));
    const edits = [{ from: 1, text: "άλλο" }];
    const edit = await at.call("edit", { path: "έκθεση.docx", digest: "00000000", edits });
    expect(edit.code).toBe("ERR_FILE_BINARY");
  });

  it("is parsed once for all of its pages, and again when the file has changed", async () => {
    let runs = 0;
    // watches: how often the real reader is asked
    const counted: DocumentReader = (bytes, signal) => {
      runs += 1;
      return documents(bytes, signal);
    };
    const at = await world({
      documents: withDocumentCache(counted),
      settings: { ...ALL_OFF, outputBytes: 4_000 },
    });
    writeFileSync(
      join(at.root, "έκθεση.docx"),
      made('docx("".join(paragraph(run(f"γραμμή {number}")) for number in range(1, 401)))'),
    );
    let pages = 0;
    for (let from: number | null = 1; from !== null; pages += 1) {
      const { ok, text } = await at.call("read", { path: "έκθεση.docx", from });
      expect(ok, text).toBe(true);
      const next = /\[more: read from (\d+)\]/.exec(text)?.[1];
      from = next === undefined ? null : Number(next);
    }
    expect(pages).toBeGreaterThan(1);
    expect(runs).toBe(1);
    writeFileSync(join(at.root, "έκθεση.docx"), made('docx(paragraph(run("νέο κείμενο")))'));
    const changed = await at.call("read", { path: "έκθεση.docx" });
    expect(changed.text).toContain("νέο κείμενο");
    expect(runs).toBe(2);
  });

  it("says what is in the file and not in the text, and reads a table and a notebook", async () => {
    const at = await world({ documents });
    const row = '<row r=\\"7\\"><c r=\\"B7\\"><v>12</v></c></row>';
    const parts = '"word/vbaProject.bin": b"x", "word/document.xml": word("document", "<w:body/>")';
    writeFileSync(join(at.root, "macro.DOCM"), made(`zipped({${parts}})`));
    writeFileSync(join(at.root, "a.xlsx"), made(`xlsx({"Q1": "${row}"}, states={"Q1": "hidden"})`));
    writeFileSync(
      join(at.root, "a.ipynb"),
      JSON.stringify({ cells: [{ cell_type: "code", source: ["1+1"], outputs: [] }] }),
    );
    expect((await at.call("read", { path: "macro.DOCM" })).text).toBe(
      [
        "macro.DOCM: empty",
        "[the text of a document: only a command can change the file]",
        "[it has macros: none was run, and their text is not here]",
        "[no text was found in it]",
      ].join("\n"),
    );
    const table = (await at.call("read", { path: "a.xlsx" })).text;
    expect(table).toContain('1|## sheet "Q1" (hidden)\n2|row 7: B 12');
    expect((await at.call("read", { path: "a.ipynb" })).text).toContain("1|## cell 1, code\n2|1+1");
    writeFileSync(join(at.root, "τιμολόγιο.pdf"), made('pdf("Σύνολο: 40 €", "")'));
    const pages = (await at.call("read", { path: "τιμολόγιο.pdf" })).text;
    expect(pages).toContain("1|## page 1\n2|Σύνολο: 40 €\n3|\n4|## page 2");
    expect(pages).toContain("[1 of its 2 pages have no text that can be read: they are pictures");
  });

  it("that is a notebook is not edited by the lines of its text, whose numbers mean others in the file", async () => {
    const at = await world({ documents });
    const text = '{"cells": [\n{"cell_type": "code", "source": ["a = 1"]}\n]}\n';
    const wrote = await at.call("write", { path: "a.ipynb", text });
    const digest = /digest ([0-9a-f]+)/.exec(wrote.text)?.[1];
    expect(digest, wrote.text).toBeDefined();
    const edits = [{ from: 2, text: "a = 2" }];
    const edit = await at.call("edit", { path: "a.ipynb", digest, edits });
    expect(edit).toMatchObject({ ok: false, code: "ERR_FILE_BINARY" });
    expect(edit.text).toContain("Change it with a command");
    expect(readFileSync(join(at.root, "a.ipynb"), "utf8")).toBe(text);
  });

  it("is refused in words when it is none, and stays closed where the rules close it", async () => {
    const at = await world({ documents, files: { "a.docx": "text", ".env.docx": "KEY=1" } });
    const refused = await at.call("read", { path: "a.docx" });
    expect(refused).toMatchObject({ ok: false, code: "ERR_DOCUMENT_KIND" });
    expect(refused.text).toContain("no Word, Excel, PowerPoint or OpenDocument file");
    expect((await at.call("read", { path: ".env.docx" })).code).toBe("ERR_DENIED");
    expect((await at.call("read", { path: "gone.docx" })).code).toBe("ERR_FILE_MISSING");
  });

  it("is a file that is no text where nobody can read it", async () => {
    const at = await world();
    writeFileSync(join(at.root, "a.docx"), made('docx(paragraph(run("α")))'));
    expect((await at.call("read", { path: "a.docx" })).code).toBe("ERR_FILE_BINARY");
  });
});

// stands in: the reader of documents, for what it never does by itself: hang, die, say too much or something else.
const playing = (script: string, longestMs?: number) =>
  documentsBy([process.execPath, "-e", script], longestMs);
const bytes = Buffer.alloc(1 << 20, "a");
const never = new AbortController().signal;

describe("the program that reads a document", () => {
  it.each([
    ["takes too long", "setInterval(() => {}, 1000)", "ERR_DOCUMENT_TIME"],
    ["dies", "process.kill(process.pid, 'SIGKILL')", "ERR_DOCUMENT_PROGRAM"],
    ["says nothing", "", "ERR_DOCUMENT_PROGRAM"],
    ["says null", "console.log('null')", "ERR_DOCUMENT_PROGRAM"],
    ["says something else", 'console.log(\'{"ok":true,"text":1}\')', "ERR_DOCUMENT_PROGRAM"],
    [
      "gives a code of somebody else",
      'console.log(\'{"ok":false,"code":"ERR_DENIED","why":"x"}\')',
      "ERR_DOCUMENT_PROGRAM",
    ],
    [
      "has no end",
      "const more = () => process.stdout.write('x'.repeat(1 << 20), more); more()",
      "ERR_DOCUMENT_TOO_LARGE",
    ],
  ])("is ended when it %s", async (_what, script, code) => {
    await expect(playing(script, 3_000)(bytes, never)).rejects.toMatchObject({
      ...{ code, effect: "none" },
      message: expect.stringContaining("cannot be read"),
    });
  });

  it("that is not there is told so", async () => {
    const gone = documentsBy(["/nowhere/python"]);
    await expect(gone(bytes, never)).rejects.toMatchObject({ code: "ERR_DOCUMENT_PROGRAM" });
  });

  it("gets nothing of our environment", async () => {
    process.env.WORD_OF_THIS_TEST = "secret";
    const script =
      "console.log(JSON.stringify({ ok: true, text: Object.keys(process.env).join(), notes: [] }))";
    const { text } = await playing(script)(bytes, never);
    delete process.env.WORD_OF_THIS_TEST;
    expect(text).not.toContain("WORD_OF_THIS_TEST");
    expect(text).not.toContain("PATH");
  });

  it("has no terminal of ours to type into, and no folder", async () => {
    const program =
      "import json, os; print(json.dumps({'ok': True, 'text': f'{os.getsid(0) == os.getpid()} {os.getcwd()}', 'notes': []}))";
    const { text } = await documentsBy([PYTHON, "-I", "-B", "-c", program])(bytes, never);
    expect(text).toBe("True /");
  });

  it("works for two documents at once, and the others wait", async () => {
    const script =
      "const began = Date.now(); setTimeout(() => console.log(JSON.stringify({ ok: true, text: JSON.stringify([began, Date.now()]), notes: [] })), 800)";
    const read = playing(script);
    const times = await Promise.all([1, 2, 3, 4, 5].map(() => read(Buffer.from("a"), never)));
    const spans = times.map(({ text }) => JSON.parse(text) as [number, number]);
    const most = spans.map(([at]) => spans.filter(([from, to]) => from <= at && at < to).length);
    expect(Math.max(...most)).toBeLessThanOrEqual(2);
  });

  it("ends at once with the run", async () => {
    const stop = new AbortController();
    const began = performance.now();
    const asked = playing("setInterval(() => {}, 1000)")(bytes, stop.signal);
    setTimeout(() => stop.abort(new Error("the run is over")), 200);
    await expect(asked).rejects.toThrow("the run is over");
    expect(performance.now() - began).toBeLessThan(5_000);
    await expect(playing("")(bytes, stop.signal)).rejects.toThrow("the run is over");
  });
});

it("the program is where this test looks for it", () => {
  expect(existsSync(PYTHON)).toBe(true);
});
