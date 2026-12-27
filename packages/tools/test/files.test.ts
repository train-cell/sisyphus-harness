import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { lineNumbers, shortDigest } from "../src/files/edit-format.ts";
import { readHeadInside } from "../src/files/head.ts";
import { placeOf } from "../src/files/place.ts";
import { partOf, removeParts, replaceFile } from "../src/files/replace.ts";
import { linesOf, readTextFile, sha256Of, type TextFile } from "../src/files/text-file.ts";
import { folderWith, read, removeFolders } from "./support/world.ts";

afterEach(removeFolders);
const go = new AbortController().signal;

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return "done";
  } catch (error) {
    return (error as { code: string }).code;
  }
}

describe("the real place of a path", () => {
  it("resolves names, absolute paths and links inside the project", async () => {
    const root = folderWith({ "src/a.ts": "", "έγγραφα/σημείωση.md": "" });
    symlinkSync(join(root, "src"), join(root, "link"));
    expect(await placeOf(root, "src/../src/a.ts")).toEqual({
      absolute: join(root, "src/a.ts"),
      relative: "src/a.ts",
    });
    expect((await placeOf(root, join(root, "src/a.ts"))).relative).toBe("src/a.ts");
    expect((await placeOf(root, "link/a.ts")).relative).toBe("src/a.ts");
    expect((await placeOf(root, "έγγραφα/σημείωση.md")).relative).toBe("έγγραφα/σημείωση.md");
    expect((await placeOf(root, "new/deep/file.ts")).relative).toBe("new/deep/file.ts");
    expect((await placeOf(root, ".")).relative).toBe(".");
  });

  it("refuses every way out of the project", async () => {
    const root = folderWith({ "a.txt": "" });
    const other = folderWith({ "secret.txt": "x" });
    symlinkSync(other, join(root, "out"));
    symlinkSync(join(other, "nobody"), join(root, "nowhere"));
    for (const path of [
      "..",
      "../x",
      "/etc/passwd",
      "~/x",
      "~",
      "out/secret.txt",
      "out/new",
      "nowhere",
    ])
      expect([path, await codeOf(placeOf(root, path))]).toEqual([path, "ERR_PATH_OUTSIDE"]);
    for (const path of ["", "  ", "a\0b"])
      expect(await codeOf(placeOf(root, path))).toBe("ERR_PATH_INVALID");
    expect(await codeOf(placeOf(root, "a.txt/b"))).toBe("ERR_PATH_KIND");
    expect(await codeOf(placeOf(join(root, "gone"), "a"))).toBe("ERR_PROJECT_MISSING");
  });
});

function fileOf(text: string): TextFile {
  return {
    place: { absolute: "/a", relative: "a" },
    text,
    sha256: sha256Of(text),
    mode: 0o644,
    hasMark: false,
    lineEnd: text.includes("\r\n") ? "\r\n" : "\n",
  };
}

describe("edits by line number", () => {
  const apply = (text: string, ...edits: object[]) => {
    const file = fileOf(text);
    return lineNumbers.apply(file, { digest: shortDigest(file.sha256), edits: edits as never })
      .text;
  };
  const cases: [string, string, object[], string][] = [
    ["one line", "a\nb\nc\n", [{ from: 2, text: "B" }], "a\nB\nc\n"],
    ["a range by more lines", "a\nb\nc\n", [{ from: 1, to: 2, text: "x\ny\nz" }], "x\ny\nz\nc\n"],
    ["a text with its own last end", "a\nb\n", [{ from: 2, text: "B\n" }], "a\nB\n"],
    ["an empty line in the place of one", "a\nb\nc\n", [{ from: 2, text: "\n" }], "a\n\nc\n"],
    ["nothing in the place of one", "a\nb\nc\n", [{ from: 2, text: "" }], "a\nc\n"],
    ["everything away", "a\nb\n", [{ from: 1, to: 2, text: "" }], ""],
    ["lines at the top", "a\n", [{ after: 0, text: "x" }], "x\na\n"],
    ["lines at the end", "a\n", [{ after: 1, text: "x" }], "a\nx\n"],
    ["lines in an empty file", "", [{ after: 0, text: "x\ny" }], "x\ny\n"],
    [
      "two places with the old numbers",
      "a\nb\nc\nd\n",
      [
        { from: 4, text: "D" },
        { from: 1, text: "1\n2" },
      ],
      "1\n2\nb\nc\nD\n",
    ],
    ["Greek", "καλημέρα\nκόσμε\n", [{ from: 2, text: "Ελλάδα" }], "καλημέρα\nΕλλάδα\n"],
    ["Windows line ends", "a\r\nb\r\n", [{ from: 2, text: "B\nC" }], "a\r\nB\r\nC\r\n"],
    [
      "mixed line ends elsewhere",
      "a\r\nb\r\nc\nd\r\n",
      [{ from: 1, text: "A" }],
      "A\r\nb\r\nc\nd\r\n",
    ],
    ["a file without a last end", "a\nb", [{ from: 2, text: "B" }], "a\nB"],
    ["more after a line without an end", "a\nb", [{ after: 2, text: "c" }], "a\nb\nc"],
    ["the line before one without an end", "a\nb", [{ from: 1, text: "A" }], "A\nb"],
  ];
  it.each(cases)("%s", (_what, before, edits, after) => {
    expect(apply(before, ...edits)).toBe(after);
  });

  const wrong: [string, object[]][] = [
    ["a line that is not there", [{ from: 4, text: "x" }]],
    ["a range that ends outside", [{ from: 3, to: 4, text: "x" }]],
    ["a range backwards", [{ from: 2, to: 1, text: "x" }]],
    ["a place after the end", [{ after: 4, text: "x" }]],
    [
      "two edits of one line",
      [
        { from: 1, to: 2, text: "x" },
        { from: 2, text: "y" },
      ],
    ],
    [
      "two additions at one place",
      [
        { after: 1, text: "x" },
        { after: 1, text: "y" },
      ],
    ],
    ["an addition of nothing", [{ after: 1, text: "" }]],
    ["no place at all", [{ text: "x" }]],
    ["from and after together", [{ from: 1, after: 1, text: "x" }]],
  ];
  it.each(wrong)("refuses %s", (_what, edits) => {
    expect(() => apply("a\nb\nc\n", ...edits)).toThrow("Nothing was written");
  });

  it("refuses the digest of another content and one that is too short to mean anything", () => {
    const file = fileOf("a\n");
    const edits = [{ from: 1, text: "b" }];
    for (const digest of [shortDigest(sha256Of("other")), file.sha256.slice(0, 4), ""]) {
      expect(() => lineNumbers.apply(file, { digest, edits })).toThrow("Read it again");
    }
  });

  it("says where the new lines are", () => {
    const file = fileOf("a\nb\nc\nd\n");
    const edits = [
      { from: 1, text: "1\n2\n3" },
      { from: 3, text: "C" },
    ];
    const { near } = lineNumbers.apply(file, { digest: file.sha256, edits });
    expect(near.map(({ mark, text }) => mark + text)).toEqual(["11", "22", "33", "4b", "5C", "6d"]);
  });
});

describe("a new version of a file", () => {
  const version = (
    root: string,
    name: string,
    text: string,
    before: string | null,
    mode = 0o644,
  ) => ({
    place: { absolute: join(root, name), relative: name },
    bytes: Buffer.from(text),
    before: before === null ? null : sha256Of(before),
    mode,
  });

  it("takes the place of the old one with the rights of the file, and leaves nothing beside it", async () => {
    const root = folderWith({ "run.sh": "old" });
    chmodSync(join(root, "run.sh"), 0o755);
    const file = await readTextFile({ absolute: join(root, "run.sh"), relative: "run.sh" });
    await replaceFile(version(root, "run.sh", "new", "old", file?.mode), go);
    expect(read(root, "run.sh")).toBe("new");
    expect(statSync(join(root, "run.sh")).mode & 0o777).toBe(0o755);
    expect(readdirSync(root)).toEqual(["run.sh"]);
  });

  it("makes the folders of a new file, and never takes the place of one that somebody made meanwhile", async () => {
    const root = folderWith();
    await replaceFile(version(root, "a/b/c.txt", "x", null), go);
    expect(read(root, "a/b/c.txt")).toBe("x");
    expect(await codeOf(replaceFile(version(root, "a/b/c.txt", "y", null), go))).toBe(
      "ERR_STALE_BASE",
    );
    expect(read(root, "a/b/c.txt")).toBe("x");
    expect(readdirSync(join(root, "a/b"))).toEqual(["c.txt"]);
  });

  it("writes nothing when the file has changed, is gone, or the call was stopped", async () => {
    const root = folderWith({ "a.txt": "changed" });
    expect(await codeOf(replaceFile(version(root, "a.txt", "new", "old"), go))).toBe(
      "ERR_STALE_BASE",
    );
    expect(await codeOf(replaceFile(version(root, "b.txt", "new", "old"), go))).toBe(
      "ERR_STALE_BASE",
    );
    const stopped = AbortSignal.abort();
    expect(await codeOf(replaceFile(version(root, "a.txt", "new", "changed"), stopped))).toBe(
      "ERR_TOOL_STOPPED",
    );
    expect(read(root, "a.txt")).toBe("changed");
    expect(readdirSync(root)).toEqual(["a.txt"]);
  });

  it("goes on after a worker that was killed in the middle, and can clean up behind it", async () => {
    const root = folderWith({ "a.txt": "old" });
    const next = version(root, "a.txt", "new", "old");
    const part = join(root, partOf(sha256Of(next.bytes)));
    const other = join(root, partOf(sha256Of("something else")));
    for (const path of [part, other]) writeFileSync(path, "ne");
    await replaceFile(next, go);
    expect(read(root, "a.txt")).toBe("new");
    await removeParts(next.place, sha256Of(next.bytes));
    expect([existsSync(part), existsSync(other)]).toEqual([false, true]);
  });

  it("does not go through a folder that became a link", async () => {
    const root = folderWith({ "src/a.txt": "old" });
    const other = folderWith();
    symlinkSync(other, join(root, "link"));
    expect(await codeOf(replaceFile(version(root, "link/new.txt", "x", null), go))).toBe(
      "ERR_PATH_CHANGED",
    );
    expect(readdirSync(other)).toEqual([]);
  });
});

describe("reading a file", () => {
  const at = (root: string, name: string) => ({ absolute: join(root, name), relative: name });

  it("keeps the mark of the byte order and the line ends apart from the text", async () => {
    const root = folderWith({ "a.txt": "\ufeffα\r\nβ\r\n" });
    const file = await readTextFile(at(root, "a.txt"));
    expect([file?.text, file?.hasMark, file?.lineEnd]).toEqual(["α\r\nβ\r\n", true, "\r\n"]);
    expect(linesOf(file?.text ?? "")).toEqual(["α", "β"]);
    expect(await readTextFile(at(root, "gone"))).toBeNull();
  });

  it("refuses what is no text, a folder, a link at the end and a file that is too large", async () => {
    const root = folderWith({ "a/b": "", big: "x".repeat((8 << 20) + 1) });
    writeFileSync(join(root, "zero"), Buffer.from([1, 0, 2]));
    writeFileSync(join(root, "latin"), Buffer.from([0xe1, 0xe2, 0x20]));
    linkSync(join(root, "zero"), join(root, "same"));
    symlinkSync(join(root, "zero"), join(root, "link"));
    const codes = await Promise.all(
      ["zero", "latin", "a", "link", "big"].map((name) => codeOf(readTextFile(at(root, name)))),
    );
    expect(codes).toEqual([
      "ERR_FILE_BINARY",
      "ERR_FILE_BINARY",
      "ERR_PATH_KIND",
      "ERR_PATH_CHANGED",
      "ERR_FILE_TOO_LARGE",
    ]);
  });
});

describe("reading the head of a file of a folder", () => {
  it("gives the first bytes of an ordinary file of the folder, and no more than were asked for", async () => {
    const folder = mkdtempSync(join(tmpdir(), "head-"));
    try {
      writeFileSync(join(folder, "a.txt"), "abcdefgh");
      expect((await readHeadInside(folder, "a.txt", 4))?.toString()).toBe("abcd");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("gives null for a pipe, a link, a folder, a missing name and a name outside the folder, and does not wait for a pipe", async () => {
    const folder = mkdtempSync(join(tmpdir(), "head-"));
    const other = mkdtempSync(join(tmpdir(), "head-other-"));
    try {
      writeFileSync(join(folder, "a.txt"), "x");
      writeFileSync(join(other, "b.txt"), "y");
      execFileSync("mkfifo", [join(folder, "pipe")]);
      symlinkSync(join(folder, "a.txt"), join(folder, "link"));
      symlinkSync(join(other, "b.txt"), join(folder, "outside-link"));
      mkdirSync(join(folder, "dir"));
      const names = [
        "pipe",
        "link",
        "outside-link",
        "dir",
        "missing.txt",
        `../${basename(other)}/b.txt`,
      ];
      for (const name of names)
        expect([name, await readHeadInside(folder, name, 8)]).toEqual([name, null]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
      rmSync(other, { recursive: true, force: true });
    }
  });
});
