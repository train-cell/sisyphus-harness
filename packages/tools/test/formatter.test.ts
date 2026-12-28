/** The formatter of the person after an edit (plan §7.2): it reads the file that the edit has written and prints the text, and our own writer puts
 * that into the file. The real kernel, sandbox and files; the formatters are small programs of this test. */
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withSnapshots } from "@harness/runtime";
import { afterEach, describe, expect, it } from "vitest";
import { commandOf } from "../src/files/formatter.ts";
import { sha256Of } from "../src/files/text-file.ts";
import { ALL_OFF } from "../src/settings.ts";
import { read, removeFolders, type World, type WorldOptions, world } from "./support/world.ts";

afterEach(removeFolders);

/** Two spaces instead of a tab, one empty line at most, nothing behind a line, and the line ends of this program instead of those of the file. */
const TIDY = `binmode STDIN; binmode STDOUT; local $/; $_ = <STDIN>; s/\\r//g;
s/^\\t+/"  " x length($&)/gme; s/[ \\t]+$//gm; s/\\n{3,}/\\n\\n/g; print;`;
const PROGRAMS = {
  "tidy.pl": TIDY,
  "wrong.pl": 'print STDERR "line 2: a bracket is open\\nmore\\n"; exit 2;',
  "slow.pl": "sleep 20;",
  "silent.pl": "1;",
  "itself.pl": 'open(my $f, ">", $ARGV[0]); print $f "mine\\n"; close $f; print "a.txt 20ms\\n";',
  "counts.pl": 'open(my $f, ">>", "times"); print $f "x"; close $f; exit 127;',
};
const never = new AbortController().signal;

async function formatting(command: string, more: WorldOptions = {}): Promise<World> {
  const at = await world({
    formatters: { ".txt": command },
    ...more,
    files: { "a.txt": "one\ntwo\nthree\nfour\nfive\nsix\n", ...PROGRAMS, ...more.files },
  });
  for (const name of Object.keys(PROGRAMS)) at.rules.command("allow", ["perl", name]);
  return at;
}
const digestIn = (text: string) => /digest ([0-9a-f]+)/.exec(text)?.[1] ?? "";
const digestOf = (at: World, name: string) => sha256Of(readFileSync(join(at.root, name)));
/** Line `at` of the file gets this text. */
const edits = async (at: World, name: string, line: number, text: string) => {
  const digest = digestIn((await at.call("read", { path: name })).text);
  return at.call("edit", { path: name, digest, edits: [{ from: line, text }] });
};

describe("a file that has a formatter", () => {
  it("is in its form after an edit, and the answer has the lines and the digest as they are now", async () => {
    const at = await formatting("perl tidy.pl");
    const done = await edits(at, "a.txt", 3, "\tthree  \n\n\n\nand more\t");
    expect(done).toMatchObject({ ok: true, effect: "done" });
    expect(read(at.root, "a.txt")).toBe("one\ntwo\n  three\n\nand more\nfour\nfive\nsix\n");
    const lines = done.text.split("\n");
    expect(lines[0]).toBe(
      "a.txt is changed, and the formatter of .txt files has put it into its form. Around the change it is now:",
    );
    expect(digestOf(at, "a.txt").startsWith(digestIn(done.text))).toBe(true);
    expect(lines.slice(2)).toEqual([
      "1|one",
      "2|two",
      "3|  three",
      "4|",
      "5|and more",
      "6|four",
      "7|five",
    ]);
    // The model goes on from there.
    const next = await at.call("edit", {
      ...{ path: "a.txt", digest: digestIn(done.text), edits: [{ from: 1, text: "1" }] },
    });
    expect(next.ok, next.text).toBe(true);
  });

  it("is in its form after it was written, and the model hears that it is not what it wrote", async () => {
    const at = await formatting("perl tidy.pl");
    const done = await at.call("write", { path: "new/b.txt", text: "\ta\n" });
    expect(read(at.root, "new/b.txt")).toBe("  a\n");
    expect(done.text).toMatch(
      /^new\/b\.txt is written: 1 lines, digest [0-9a-f]+\n\[the formatter of \.txt files has changed what you wrote: read it before you edit it\]$/,
    );
    expect(digestOf(at, "new/b.txt").startsWith(digestIn(done.text))).toBe(true);
  });

  it("changes nothing in an answer when it has nothing to change, or when the file is of another kind", async () => {
    const [with_, without] = [
      await formatting("perl tidy.pl"),
      await formatting("perl tidy.pl", { formatters: { ".md": "perl tidy.pl" } }),
    ];
    const [a, b] = [await edits(with_, "a.txt", 2, "2"), await edits(without, "a.txt", 2, "2")];
    expect(a.text).toBe(b.text);
    expect((await edits(without, "a.txt", 2, "\t2 ")).ok).toBe(true);
    expect(read(without.root, "a.txt")).toContain("\t2 \n");
  });

  it("keeps the ends of its lines, its mark and its rights, and any name goes to the command whole", async () => {
    for (const name of ["a b.txt", "it's.txt", "-x.txt", "$(touch no).TXT"]) {
      const at = await formatting("perl tidy.pl", {
        files: { [name]: "\ufeffone\r\ntwo\r\n" },
      });
      chmodSync(join(at.root, name), 0o755);
      const done = await edits(at, name, 2, "\ttwo");
      expect(done.text, name).toContain("has put it into its form");
      expect(read(at.root, name)).toBe("\ufeffone\r\n  two\r\n");
      expect(existsSync(join(at.root, "no"))).toBe(false);
    }
    expect(commandOf("x --name {file}", "it's $&.ts")).toBe(
      "x --name 'it'\\''s $&.ts' < 'it'\\''s $&.ts'",
    );
    expect(commandOf("x", "-n.ts")).toBe("x < './-n.ts'");
  });

  it("shows a long change only in part, and says where the rest is", async () => {
    const at = await formatting("perl tidy.pl", {
      files: { "long.txt": Array.from({ length: 200 }, (_, n) => `\tline ${n + 1}\n`).join("") },
    });
    const done = await edits(at, "long.txt", 100, "one hundred");
    const lines = done.text.split("\n");
    expect(lines.filter((line) => /^\d+\|/.test(line))).toHaveLength(60);
    expect(lines.at(-1)).toBe("[140 more lines are in between: read them from 61]");
  });
});

describe("what the model knows after a formatter", () => {
  it("is the whole file when it knew the whole one, and a part when it had read a part", async () => {
    for (const lines of [6, 2]) {
      const at = await formatting("perl tidy.pl");
      const digest = digestIn((await at.call("read", { path: "a.txt", lines })).text);
      const edit = { path: "a.txt", digest, edits: [{ from: 1, text: "\t1" }] };
      const now = digestIn((await at.call("edit", edit)).text);
      const over = await at.call("write", { path: "a.txt", digest: now, text: "all of it\n" });
      expect(over.code, `${lines} lines`).toBe(lines === 6 ? undefined : "ERR_PART_READ");
    }
  });

  it("are also the problems of the file as it is now, and what the edit had to say besides", async () => {
    const at = await formatting("perl tidy.pl", {
      files: { "f.txt": "export function one() {}\nexport function two() {}\nthree\n" },
      // stands in: the language server, which finds a problem in the text of the edit and none in the formatted one.
      watch: { after: async ([change]) => (change?.after.includes("\t") ? "a tab" : "no tab") },
    });
    const done = await edits(at, "f.txt", 1, "\ta\nb\nc\nd");
    const [last, before] = done.text.split("\n").toReversed();
    expect(last).toBe("no tab");
    expect(done.text).not.toContain("a tab");
    expect(before).toMatch(/^\[gone from the file: `export function one\(\) \{\}`/);
  });

  it("is that a very long file stays as the edit has written it", async () => {
    const long = `${"x".repeat(300)}\n`;
    const at = await formatting("perl tidy.pl", { files: { "long.txt": long.repeat(1_000) } });
    const done = await edits(at, "long.txt", 1, "\tone");
    expect(done.text).toContain("did not run: the file is too long for it");
    expect(read(at.root, "long.txt").startsWith("\tone\n")).toBe(true);
  });
});

describe("what a formatter has changed", () => {
  it("is a change of its own in the record, and what the undo keeps is the file of before and of after both", async () => {
    const at = await formatting("perl tidy.pl");
    const before = digestOf(at, "a.txt");
    const scratch = join(at.home, "scratch");
    const host = withSnapshots({ host: at.tools, store: at.store, scratch });
    const digest = digestIn((await at.call("read", { path: "a.txt" })).text);
    const edit = { path: "a.txt", digest, edits: [{ from: 1, text: "\tone" }] };
    expect((await at.call("edit", edit, never, host)).ok).toBe(true);
    const [end] = await at.events("files_end");
    expect(end?.changes).toEqual([
      expect.objectContaining({
        path: "a.txt",
        before: expect.objectContaining({ sha256: before }),
        after: expect.objectContaining({ sha256: digestOf(at, "a.txt") }),
      }),
    ]);
    const inside = await at.events("inside_call");
    expect(inside.map(({ tool, summary }) => [tool, summary])).toEqual([
      ["bash", "bash: perl tidy.pl < 'a.txt'"],
      ["format", "format a.txt"],
    ]);
  });
});

describe("the writer of a formatted text", () => {
  it("asks for no right, so nobody but an edit can reach it", async () => {
    const settings = { ...ALL_OFF, codeMode: true, deferral: true };
    const at = await formatting("perl tidy.pl", { settings });
    expect(at.tools.tools.map(({ name }) => name)).not.toContain("format");
    const digest = digestOf(at, "a.txt");
    const values = { path: "a.txt", text: "x", digest, since: "", verb: "edit", name: "n" };
    const all = { ...values, remarks: [] };
    const script = `return await tools.format(${JSON.stringify(all)});`;
    expect((await at.call("code", { script })).ok).toBe(false);
    expect((await at.call("tool_search", { call: "format", arguments: all })).ok).toBe(false);
    expect(digestOf(at, "a.txt")).toBe(digest);
  });
});

describe("the questions about an edit with a formatter", () => {
  it("in the mode that asks are one about the edit and one about the command, and a no to the command holds for the run", async () => {
    const asked: string[] = [];
    const at = await formatting("perl ask.pl", {
      files: { "ask.pl": TIDY },
      contract: { mode: "ask" },
      // stands in: the person, who allows the edit and says no to the command.
      approver: {
        ask: async ({ tool }) => {
          asked.push(tool);
          return tool === "edit" ? { yes: true } : { yes: false, reason: "not this one" };
        },
      },
    });
    expect((await edits(at, "a.txt", 2, "\t2")).text).toContain("not this one");
    expect(asked).toEqual(["edit", "bash"]);
    // Whoever has said no is not asked again after the next edit.
    await edits(at, "a.txt", 3, "\t3");
    expect(asked).toEqual(["edit", "bash", "edit"]);
  });
});

describe("a formatter that does not give a text", () => {
  const stays = async (at: World, why: string | RegExp) => {
    const done = await edits(at, "a.txt", 2, "\t2");
    expect(done.ok, done.text).toBe(true);
    expect(read(at.root, "a.txt")).toBe("one\n\t2\nthree\nfour\nfive\nsix\n");
    expect(digestOf(at, "a.txt").startsWith(digestIn(done.text))).toBe(true);
    expect(done.text.split("\n").at(-1)).toMatch(why);
  };

  it("leaves the edit as it is, and one line says why", async () => {
    await stays(
      await formatting("perl wrong.pl"),
      /^\[the formatter of \.txt files ended with 2: line 2: a bracket is open\]$/,
    );
    await stays(await formatting("perl silent.pl"), /files printed nothing\]$/);
    await stays(
      await formatting("perl slow.pl", { formatSeconds: 1 }),
      /files did not end in 1 s\]$/,
    );
  });

  it("is tried once in a run when it is not there or may not run, and not after every edit", async () => {
    const at = await formatting("perl counts.pl");
    await stays(at, /files cannot be started here: .*It is not tried again in this run\]$/);
    expect((await edits(at, "a.txt", 3, "\t3")).text).not.toContain("formatter");
    expect(read(at.root, "times")).toBe("x");

    const refused = await formatting("perl tidy.pl");
    refused.rules.command("deny", ["perl", "tidy.pl"]);
    await stays(refused, /files did not run: .*It is not tried again in this run\]$/);
    expect((await edits(refused, "a.txt", 3, "\t3")).text).not.toContain("formatter");
  });

  it("that writes into the file by itself is found out, and what it prints does not become the file", async () => {
    const at = await formatting("perl itself.pl {file}");
    const done = await edits(at, "a.txt", 2, "\t2");
    expect(done.text).toContain("has changed the file by itself instead of printing the text");
    expect(read(at.root, "a.txt")).toBe("mine\n");
  });

  it("because the file has a credential, which no command prints, takes none out of the file", async () => {
    const key = ["ghp", "a".repeat(36)].join("_");
    const at = await formatting("perl tidy.pl", { files: { "k.txt": `one\n\tkey ${key}\n` } });
    const done = await edits(at, "k.txt", 1, "1");
    expect(done.ok, done.text).toBe(true);
    expect(read(at.root, "k.txt")).toBe(`1\n\tkey ${key}\n`);
    expect(done.text).toContain("[the formatter of .txt files gave a text that was not written");
    expect(done.text).not.toContain(key);
  });

  it("because the file has a secret that the owner has stored, leaves that secret where it is", async () => {
    const word = "a-word-that-nobody-guesses-4711";
    const at = await formatting("perl tidy.pl", { files: { "s.txt": `one\n\tpass ${word}\n` } });
    await at.owner.call("trust.secret_set", { name: "probe", value: word });
    const done = await edits(at, "s.txt", 1, "1");
    expect(done.ok, done.text).toBe(true);
    expect(read(at.root, "s.txt")).toBe(`1\n\tpass ${word}\n`);
    expect(done.text).toContain("was not used: the file has a stored secret");
  });

  it("because it is stopped with the run leaves what the edit has written", async () => {
    const at = await formatting("perl slow.pl");
    const digest = digestIn((await at.call("read", { path: "a.txt" })).text);
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 1_000);
    const edit = { path: "a.txt", digest, edits: [{ from: 1, text: "1" }] };
    const done = await at.call("edit", edit, stop.signal);
    expect(done.ok, done.text).toBe(true);
    expect(read(at.root, "a.txt")).toMatch(/^1\ntwo\n/);
    writeFileSync(join(at.root, "a.txt"), "");
  });
});
