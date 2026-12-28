/** What was judged is what is done, also when somebody else changes the disk meanwhile. */
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { versionOf as changedText, written } from "../src/core/file-tools.ts";
import { shortDigest } from "../src/files/edit-format.ts";
import { readHeadInside } from "../src/files/head.ts";
import { holdInside } from "../src/files/held-folder.ts";
import { type NewVersion, removeParts, replaceFile } from "../src/files/replace.ts";
import { readTextFile, sha256Of } from "../src/files/text-file.ts";
import { flipping } from "./support/flipper.ts";
import { folderWith, read, removeFolders, world } from "./support/world.ts";

afterEach(removeFolders);
const go = new AbortController().signal;
const digest = (text: string) => shortDigest(sha256Of(text));

const versionOf = (root: string, name: string, text: string | Buffer, before: string | null) =>
  ({
    place: { absolute: join(root, name), relative: name },
    bytes: Buffer.from(text),
    before: before === null ? null : sha256Of(before),
    mode: 0o644,
  }) satisfies NewVersion;

describe("a link that turns after the kernel was asked", () => {
  const calls: [string, object][] = [
    ["read", { path: "link" }],
    ["edit", { path: "link", digest: digest("same\n"), edits: [{ from: 1, text: "changed" }] }],
    ["write", { path: "link", digest: digest("same\n"), text: "changed\n" }],
  ];
  it.each(calls)("does not lead %s to a place that nobody judged", async (name, values) => {
    const { call, root, kernel, rules } = await world({
      files: { "open.txt": "same\n", "locked.txt": "same\n" },
    });
    rules.path("deny", "locked.txt");
    symlinkSync("open.txt", join(root, "link"));
    const last = name === "read" ? 1 : 2;
    kernel.afterAnswer = (_request, count) => {
      if (count !== last) return;
      unlinkSync(join(root, "link"));
      symlinkSync("locked.txt", join(root, "link"));
    };
    const { text } = await call(name, values);
    expect(kernel.answers.at(last - 1)?.verdict).toBe("allow");
    expect(text).not.toContain("locked");
    expect(read(root, "locked.txt")).toBe("same\n");
    expect(kernel.asked.map(({ paths }) => paths)).not.toContainEqual([join(root, "locked.txt")]);
  });
});

describe("a folder that becomes a link after the kernel was asked", () => {
  it.each([
    ["read", { path: "src/a.txt" }],
    ["edit", { path: "src/a.txt", digest: digest("same\n"), edits: [{ from: 1, text: "x" }] }],
    ["write", { path: "src/a.txt", digest: digest("same\n"), text: "x\n" }],
  ])("does not lead %s into another folder", async (name, values) => {
    const { call, root, kernel } = await world({
      files: { "src/a.txt": "same\n", "locked/a.txt": "same\n" },
    });
    const last = name === "read" ? 1 : 2;
    kernel.afterAnswer = (_request, count) => {
      if (count !== last) return;
      renameSync(join(root, "src"), join(root, "old"));
      symlinkSync("locked", join(root, "src"));
    };
    expect(await call(name, values)).toMatchObject({ ok: false, code: "ERR_PATH_CHANGED" });
    expect(read(root, "locked/a.txt")).toBe("same\n");
  });

  it("is seen when the file is open already", async () => {
    const root = folderWith({ "locked/a.txt": "same\n" });
    symlinkSync("locked", join(root, "src"));
    const place = { absolute: join(root, "src/a.txt"), relative: "src/a.txt" };
    await expect(readTextFile(place)).rejects.toMatchObject({ code: "ERR_PATH_CHANGED" });
  });

  // The system itself refuses only a link at the end of the path of a folder. Here it is in the middle.
  it.each([
    ["a new version", "src/in/a.txt", "same\n"],
    ["a new file", "src/in/b.txt", null],
    ["a new folder", "src/in/new/b.txt", null],
  ])("is seen when %s is written below it", async (_what, name, before) => {
    const root = folderWith({ "locked/in/a.txt": "same\n" });
    symlinkSync("locked", join(root, "src"));
    const writing = replaceFile(versionOf(root, name, "x\n", before), go);
    await expect(writing).rejects.toMatchObject({ code: "ERR_PATH_CHANGED" });
    expect(readdirSync(join(root, "locked/in"))).toEqual(["a.txt"]);
    expect(read(root, "locked/in/a.txt")).toBe("same\n");
  });
});

describe("a folder that a command turns into a link and back all the time", () => {
  // macOS makes a path out of the number of a folder and then walks along it, so a link can come in between: 2 of 60,000 reads and 3 of
  // 60,000 new names went to the other place. Linux goes to the open folder itself, and there is no way on which a link could stand.
  it("is held by a path on which the system follows no link", async () => {
    const root = folderWith({ "src/a.txt": "inside", "src/in/a.txt": "inside" });
    symlinkSync("in", join(root, "src/to"));
    const folder = await holdInside({ absolute: join(root, "src"), relative: "src" }, "itself");
    const opened = (name: string) =>
      open(folder.pathOf(name)).then(
        (file) => file.close().then(() => "opened"),
        (error: { code?: string }) => error.code,
      );
    try {
      renameSync(join(root, "src"), join(root, "moved"));
      expect(await opened("a.txt")).toBe("opened");
      expect(await opened("in/a.txt")).toBe("opened");
      expect(await opened("to/a.txt")).toBe(process.platform === "linux" ? "opened" : "ELOOP");
    } finally {
      await folder.close();
    }
  });

  it("never leads a new file, a new version or a new folder to the other place", async () => {
    const root = folderWith({ "src/a.txt": "old\n" });
    const other = folderWith({ "a.txt": "old\n" });
    // Whatever comes into the other place is seen, also when it is gone a moment later.
    const before = statSync(other, { bigint: true }).mtimeNs;
    const flipper = await flipping(join(root, "src"), other);
    try {
      const ends = { done: 0, refused: 0 };
      // About one of 200 finds the folder in its place all the time. Without any that is done this would prove nothing.
      for (let round = 0; round < 400 || (ends.done === 0 && round < 20_000); round += 1) {
        const [name, old] = [
          ["src/a.txt", "old\n"] as const,
          [`src/new-${round}.txt`, null] as const,
          [`src/deep-${round}/x.txt`, null] as const,
        ][round % 3] ?? ["src/a.txt", null];
        const ended = await replaceFile(versionOf(root, name, "old\n", old), go).then(
          () => "done" as const,
          () => "refused" as const,
        );
        ends[ended] += 1;
      }
      expect(ends.done).toBeGreaterThan(0);
      expect(flipper.isWorking()).toBe(true);
    } finally {
      await flipper.stop();
    }
    expect(readdirSync(other)).toEqual(["a.txt"]);
    expect(statSync(other, { bigint: true }).mtimeNs).toBe(before);
  });

  it("never gives a reader what stands in the other place", async () => {
    const root = folderWith({ "src/a.txt": "inside", "src/in/a.txt": "inside" });
    const other = folderWith({ "a.txt": "outside", "in/a.txt": "outside" });
    const flipper = await flipping(join(root, "src"), other);
    const seen = new Set<string>();
    try {
      for (let round = 0; round < 3_000; round += 1) {
        const name = round % 2 === 0 ? "src/a.txt" : "src/in/a.txt";
        const said = await readTextFile({ absolute: join(root, name), relative: name }).then(
          (file) => file?.text ?? "not there",
          (error: { code?: string }) => `refused: ${error.code}`,
        );
        seen.add(said);
      }
      expect(flipper.isWorking()).toBe(true);
    } finally {
      await flipper.stop();
    }
    expect(seen).toContain("inside");
    // Which of these come is a matter of the moment. Any other reason would be a fault of the reader.
    const honest = ["inside", "not there", "refused: ERR_PATH_CHANGED"];
    expect([...seen].filter((said) => !honest.includes(said))).toEqual([]);
  }, 60_000);

  it("never gives the first lines of a new file from the other place", async () => {
    const root = folderWith({ "src/a.txt": "inside" });
    const other = folderWith({ "a.txt": "outside" });
    const flipper = await flipping(join(root, "src"), other);
    const seen = new Set<string>();
    try {
      for (let round = 0; round < 5_000; round += 1)
        seen.add(String(await readHeadInside(root, "src/a.txt", 100)));
      expect(flipper.isWorking()).toBe(true);
    } finally {
      await flipper.stop();
    }
    expect(seen).toContain("inside");
    expect([...seen].filter((said) => !["inside", "null"].includes(said))).toEqual([]);
  }, 60_000);

  it("does not lead the removal of old parts to the other place", async () => {
    const part = `.${sha256Of("x").slice(0, 32)}.000000000000.part`;
    const root = folderWith();
    const other = folderWith({ [part]: "x" });
    symlinkSync(other, join(root, "src"));
    await removeParts({ absolute: join(root, "src/a.txt"), relative: "src/a.txt" }, sha256Of("x"));
    expect(readdirSync(other)).toEqual([part]);
    unlinkSync(join(root, "src"));
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", part), "x");
    await removeParts({ absolute: join(root, "src/a.txt"), relative: "src/a.txt" }, sha256Of("x"));
    expect(readdirSync(join(root, "src"))).toEqual([]);
  });
});

describe("the folders of a new file", () => {
  it("are not made behind a link that came meanwhile", async () => {
    const root = folderWith({ "a.txt": "" });
    const other = folderWith();
    symlinkSync(other, join(root, "new"));
    await expect(replaceFile(versionOf(root, "new/deep/x.txt", "x", null), go)).rejects.toThrow(
      expect.objectContaining({ code: "ERR_PATH_CHANGED" }),
    );
    expect(readdirSync(other)).toEqual([]);
  });

  it("are not made when the call was stopped before", async () => {
    const root = folderWith({ "a.txt": "" });
    const work = replaceFile(versionOf(root, "new/x.txt", "x", null), AbortSignal.abort());
    await expect(work).rejects.toThrow(expect.objectContaining({ code: "ERR_TOOL_STOPPED" }));
    expect(readdirSync(root)).toEqual(["a.txt"]);
  });
});

describe("two that write one file", () => {
  it("never show a half, also when they write the same", async () => {
    const root = folderWith();
    const bytes = Buffer.alloc(6 << 20, "x");
    const version = versionOf(root, "a.txt", bytes, "old");
    const sizes = new Set<number>();
    for (let round = 0; round < 12; round += 1) {
      writeFileSync(join(root, "a.txt"), "old");
      let isOver = false;
      const first = replaceFile(version, go);
      await new Promise((next) => setTimeout(next, round % 6));
      const all = Promise.allSettled([first, replaceFile(version, go)]).then((ends) => {
        isOver = true;
        return ends;
      });
      while (!isOver) {
        sizes.add(readFileSync(join(root, "a.txt")).length);
        await new Promise((next) => setImmediate(next));
      }
      expect((await all).some(({ status }) => status === "fulfilled")).toBe(true);
      sizes.add(readFileSync(join(root, "a.txt")).length);
      expect(readdirSync(root)).toEqual(["a.txt"]);
    }
    expect([...sizes].filter((size) => size !== 3 && size !== bytes.length)).toEqual([]);
  });

  it("cannot both replace the same version", async () => {
    const root = folderWith();
    for (let round = 0; round < 60; round += 1) {
      writeFileSync(join(root, "a.txt"), "old");
      const ends = await Promise.allSettled(
        ["one", "two"].map((text) => replaceFile(versionOf(root, "a.txt", text, "old"), go)),
      );
      expect(ends.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    }
  });
});

describe("the rules of now", () => {
  it("count after a long question too", async () => {
    const at = await world({
      contract: { mode: "ask" },
      // stands in: the person at the screen, with the answer that this test needs. The rules are those of the kernel.
      approver: {
        ask: async () => {
          at.rules.path("deny", "x.txt", { reason: "closed meanwhile" });
          return { yes: true };
        },
      },
    });
    const { call, root } = at;
    const outcome = await call("write", { path: "x.txt", text: "x" });
    expect(outcome).toMatchObject({ ok: false, code: "ERR_DENIED" });
    expect(readdirSync(root)).toEqual([]);
  });

  it("do not turn an old yes into the answer of a question that nobody was asked", async () => {
    const at = await world({
      contract: { mode: "ask" },
      // stands in: the person at the screen, with the answer that this test needs. The rules are those of the kernel.
      approver: {
        ask: async ({ answeredBy }) => {
          expect(answeredBy).toBe("review");
          at.rules.path("ask", "x.txt", { isForPerson: true });
          return { yes: true };
        },
      },
    });
    const { call, root } = at;
    const outcome = await call("write", { path: "x.txt", text: "x" });
    expect(outcome).toMatchObject({ ok: false, code: "ERR_APPROVAL_REQUIRED" });
    expect(readdirSync(root)).toEqual([]);
  });
});

describe("a file that is there", () => {
  it("keeps its line ends and its last end when the whole of it is written", async () => {
    const { call, root } = await world({ files: { "a.txt": "one\r\ntwo\r\n" } });
    // A write over a file needs all of it read first: the digest alone is no permission.
    expect((await call("read", { path: "a.txt" })).ok).toBe(true);
    const given = { path: "a.txt", digest: digest("one\r\ntwo\r\n"), text: "ένα\ntwo\r\n" };
    expect((await call("write", given)).ok).toBe(true);
    expect(read(root, "a.txt")).toBe("ένα\r\ntwo\r\n");
  });

  it.each(["one\ntwo\n", "one\r\ntwo\r\n", "one\ntwo", "one\n\n", ""])(
    "comes back from a script as it was: %j",
    async (before) => {
      const { call, root } = await world({ files: { "a.txt": before } });
      const script = `
        const file = await tools.read({ path: "a.txt" });
        await tools.write({ path: "a.txt", digest: file.digest, text: file.text });
        return "done"`;
      expect(await call("code", { script })).toMatchObject({ ok: true, text: "done" });
      expect(read(root, "a.txt")).toBe(before);
    },
  );

  it("does not lose a credential that whoever writes was not shown", async () => {
    const key = `ghp_${"a1B2".repeat(9)}`;
    const before = `name=δοκιμή\nkey=${key}\n`;
    const { call, root } = await world({ files: { "a.ini": before } });
    const script = `
      const file = await tools.read({ path: "a.ini" });
      const text = file.text.replace("name", "title");
      return await tools.write({ path: "a.ini", digest: file.digest, text });`;
    expect((await call("code", { script })).code).toBe("ERR_EDIT_INVALID");
    const shown = (await call("read", { path: "a.ini" })).text.split("2|")[1] ?? "";
    expect(shown).toContain("removed]");
    const edits = [{ from: 2, text: `${shown} # σχόλιο` }];
    const edited = await call("edit", { path: "a.ini", digest: digest(before), edits });
    expect(edited.code).toBe("ERR_EDIT_INVALID");
    expect(read(root, "a.ini")).toBe(before);
    const other = [{ from: 1, text: "title=δοκιμή" }];
    await call("edit", { path: "a.ini", digest: digest(before), edits: other });
    expect(read(root, "a.ini")).toBe(`title=δοκιμή\nkey=${key}\n`);
  });

  it("is not replaced when nobody may write it", async () => {
    const { call, root } = await world({ files: { "a.txt": "one\n" } });
    chmodSync(join(root, "a.txt"), 0o444);
    const edits = [{ from: 1, text: "two" }];
    const outcome = await call("edit", { path: "a.txt", digest: digest("one\n"), edits });
    expect(outcome).toMatchObject({ ok: false, code: "ERR_FILE_UNWRITABLE", effect: "none" });
    expect(read(root, "a.txt")).toBe("one\n");
  });
});

describe("a change of several files", () => {
  const FILES = { "a.txt": "α\n", "b.txt": "\ufeffβ\r\n", "c.txt": "γ\n" };
  const NAMES = Object.keys(FILES);

  /** All three get a new text, and the call is stopped as soon as the second one has it. */
  async function stopped(root: string, meanwhile: () => void) {
    const versions = [];
    for (const name of NAMES) {
      const file = await readTextFile({ absolute: join(root, name), relative: name });
      if (file === null) throw new Error("it was just made");
      versions.push(changedText(file, `new ${name}\n`));
    }
    let isOver = false;
    const signal = {
      get aborted() {
        if (!isOver && read(root, "b.txt").includes("new")) {
          isOver = true;
          meanwhile();
        }
        return isOver;
      },
    } as AbortSignal;
    const action = written("rename", versions, "done", undefined);
    return action.run({ signal } as never).catch((error: unknown) => error);
  }

  it("is taken back when it is stopped in the middle, byte by byte", async () => {
    const root = folderWith(FILES);
    const error = await stopped(root, () => undefined);
    expect(error).toMatchObject({ code: "ERR_TOOL_STOPPED", effect: "none" });
    for (const name of NAMES) {
      expect(read(root, name)).toBe(FILES[name as keyof typeof FILES]);
    }
    expect(readdirSync(root).sort()).toEqual(NAMES);
  });

  it("does not take back what somebody else has written meanwhile, and says how much is changed", async () => {
    const root = folderWith(FILES);
    const error = await stopped(root, () => writeFileSync(join(root, "a.txt"), "theirs\n"));
    expect(error).toMatchObject({ code: "ERR_TOOL_STOPPED", effect: "unknown" });
    expect(String(error)).toContain("Only 1 of 3 files");
    expect(NAMES.map((name) => read(root, name))).toEqual(["theirs\n", FILES["b.txt"], "γ\n"]);
  });
});
