/** `@` in a goal: the file that the person names goes to the model as evidence, read the way `read` reads it (extras §1). */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { bash, Workshop } from "./support/workshop.ts";
import { Opened } from "./tui/support/desk.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const put = (name: string, content: string | Buffer) => {
  mkdirSync(dirname(shop.inProject(name)), { recursive: true });
  writeFileSync(shop.inProject(name), content);
};

/** What the model was sent before each of its answers, one list of messages per request. */
const asked = (server: Awaited<ReturnType<Workshop["scene"]>>) =>
  server.player.requests.map(({ request }) => request.messages.map((one) => one.text));

/** What went along with the words, each once, as the model read it. */
const attached = (server: Awaited<ReturnType<Workshop["scene"]>>) => [
  ...new Set(
    asked(server)
      .flat()
      .filter((one) => one.includes("Attached by the person")),
  ),
];

describe("a file that a goal names with @", () => {
  it("goes to the model as evidence before its first answer, and the goal stays as written", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    put("src/a.ts", "export const a = 1;\nexport const b = 2;\n");
    const goal = "Explain @src/a.ts to me";
    const said = await shop.cli(["run", goal]);
    expect(said.exit).toBe(0);
    expect(said.err).toMatch(/· attached src\/a\.ts \(lines 1-2 of 2\), about \d+ tokens/);
    const [first = []] = asked(server);
    expect(first).toContain(goal);
    const notice = first.find((one) => one.includes("Attached by the person"));
    expect(notice).toContain("src/a.ts: lines 1-2 of 2");
    expect(notice).toMatch(/digest [0-9a-f]{12}\n/);
    expect(notice).toContain("export const b = 2;");
    // Evidence, not an order: the words say so, and the goal is not changed by it.
    expect(notice).toMatch(/evidence/);
    // The text goes to the model once, and not again in a later request.
    expect(
      asked(server)
        .flat()
        .filter((one) => one.includes("export const b = 2;")),
    ).toHaveLength(1);
  });

  it("takes only the lines that are named", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    put("src/lines.txt", "ένα\nδύο\nτρία\nτέσσερα\n");
    expect((await shop.cli(["run", "Look at @src/lines.txt:2-3"])).exit).toBe(0);
    const all = asked(server).flat().join("\n");
    expect(all).toContain("lines 2-3 of 4");
    expect(all).toMatch(/\|δύο\n[^\n]*\|τρία/);
    expect(all).not.toContain("ένα\n");
    expect(all).not.toContain("τέσσερα");
  });

  it("names a folder with its names two levels down and no contents", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    put("docs/one.md", "secret body one\n");
    put("docs/sub/two.md", "secret body two\n");
    put("docs/sub/deep/three.md", "secret body three\n");
    expect((await shop.cli(["run", "What is in @docs/"])).exit).toBe(0);
    const [all = ""] = attached(server);
    expect(all).toContain("The names in docs/, two levels down, without their contents:");
    expect(all).toContain("\none.md\nsub/\nsub/deep/\nsub/two.md");
    expect(all).not.toContain("deep/three.md");
    expect(all).not.toContain("secret body");
  });

  it("names a folder with its names as they are, so that `read` finds them, and none with a line break, which no run may read", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    put("Names/README.md", "x\n");
    put("Names/Καλημέρα ς.md", "x\n");
    put("Names/two\nlines.md", "x\n");
    expect((await shop.cli(["run", "What is in @Names/"])).exit).toBe(0);
    const names = (attached(server)[0] ?? "").normalize("NFC").split("\n");
    expect(names).toContain("README.md");
    expect(names).toContain("Καλημέρα ς.md");
    expect(names.join()).not.toContain("lines");
  });

  it("names what is changed and not committed with @diff, and what is staged with @staged", async () => {
    const server = await shop.scene([says(text("Ναι.")), says(text("Ναι."))]);
    put("a.txt", "ένα\nνέα γραμμή\n");
    put("νέο αρχείο.txt", "δεν το ξέρει το git\n");
    const said = await shop.cli(["run", "Review @diff"]);
    expect(said.err).toContain("attached what is changed and not committed (2 files)");
    const diff = asked(server).flat().join("\n");
    expect(diff).toContain("+νέα γραμμή");
    expect(diff).toContain('New files that git does not know yet: "νέο αρχείο.txt"');
    expect(diff).not.toContain("δεν το ξέρει");
    shop.git("add", "a.txt");
    put("b.txt", "μόνο αυτό\n");
    expect((await shop.cli(["run", "Review @staged"])).exit).toBe(0);
    const staged = asked(server).slice(1).flat().join("\n");
    expect(staged).toContain("νέα γραμμή");
    expect(staged).not.toContain("μόνο αυτό");
  });

  it("takes a name with a blank in it when it is in quotes", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    put("my notes.md", "σημείωση με κενό\n");
    expect((await shop.cli(["run", 'Read @"my notes.md" now'])).exit).toBe(0);
    expect(asked(server).flat().join("\n")).toContain("σημείωση με κενό");
  });

  it("takes the lines of a quoted name, and a name before a sign of the sentence", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    put("my notes.md", "πρώτη\nδεύτερη\nτρίτη\n");
    put("src/β.ts", "const β = 1;\n");
    const goal = 'Σύγκρινε @"my notes.md":2 με το (@src/β.ts). Τι λες για το @src/β.ts;';
    expect((await shop.cli(["run", goal])).exit).toBe(0);
    const [notes, code, ...more] = attached(server);
    expect(notes).toMatch(/my notes\.md: lines 2-2 of 3\n.*\n.*\|δεύτερη\n<\/notice>$/);
    expect(code).toContain("const β = 1;");
    // The same name twice goes along once.
    expect(more).toEqual([]);
  });

  it("is no attachment inside a word, in a mail address, or as a package name", async () => {
    const server = await shop.scene([1, 2, 3].map(() => says(text("Ναι."))));
    for (const goal of [
      "write to someone@example.com",
      "the types of @types/node are not here",
      "a word@something is no file",
    ]) {
      expect((await shop.cli(["run", goal])).exit, goal).toBe(0);
    }
    expect(server.player.requests).toHaveLength(3);
    expect(attached(server)).toEqual([]);
  });

  it("is refused in one line to the person, and never named to the model, when a rule closes the file", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    put(".env", "TOKEN=should-not-leak\n");
    const said = await shop.cli(["run", "Read @.env please"]);
    expect(said.exit).toBe(0);
    expect(said.err).toContain("· .env is not attached: a rule closes it");
    expect(
      said.err
        .trim()
        .split("\n")
        .filter((line) => line.includes(".env")),
    ).toHaveLength(1);
    expect(attached(server)).toEqual([]);
    expect(asked(server).flat().join("\n")).not.toContain("should-not-leak");
  });

  it("is refused for a link or a path out of the project, and the model hears none of it", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    put("inner/real.txt", "μέσα\n");
    rmSync(shop.inProject("escape"), { force: true });
    symlinkSync("/etc", shop.inProject("escape"));
    const said = await shop.cli(["run", "Read @escape/hosts and @../outside.txt"]);
    expect(said.exit).toBe(0);
    expect(said.err).toContain("outside the project");
    const others = asked(server)
      .flat()
      .filter((one) => one !== "Read @escape/hosts and @../outside.txt");
    expect(others.join("\n")).not.toContain("hosts");
  });

  it("says that the lines named are not there, and attaches none of them", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    put("src/short.txt", "ένα\nδύο\nτρία\nτέσσερα\n");
    const said = await shop.cli(["run", "See @src/short.txt:9-12"]);
    expect(said.exit).toBe(0);
    expect(said.err).toContain(
      "src/short.txt is not attached: there is no line 9. src/short.txt has 4.",
    );
    expect(
      asked(server)
        .flat()
        .filter((one) => one.includes("Attached by the person")),
    ).toHaveLength(0);
  });

  it("gives no closed name of a folder, says how many names go along, and that more are there", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    for (let one = 100; one < 300; one += 1) put(`nest/d/${one}.md`, "a\n");
    put("nest/d/.env.local", "TOKEN=1\n");
    const said = await shop.cli(["run", "List @nest"]);
    expect(said.err).toContain("attached nest (200 and more names, no contents)");
    const [names = ""] = attached(server);
    expect(names).toContain("\nd/\nd/100.md\n");
    expect(names).toContain("\n[more names are there]");
    expect(names).not.toContain(".env");
  });

  it("names nothing for a sign with no name after it, such as the dot at the end of a sentence", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    expect((await shop.cli(["run", "Look at the project @."])).exit).toBe(0);
    expect(asked(server).flat().join("\n")).not.toContain("the names in");
  });

  it("takes at most eight attachments and says what was left out", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    const names = Array.from({ length: 9 }, (_, one) => `many/f${one}.txt`);
    for (const name of names) put(name, `κείμενο ${name}\n`);
    const said = await shop.cli(["run", names.map((name) => `@${name}`).join(" ")]);
    expect(said.exit).toBe(0);
    expect(said.err).toContain("8 attachments go along at most");
    expect(attached(server)).toHaveLength(8);
  });

  it("is told as a file that is no text by its mark, without its bytes", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    put("pic.bin", Buffer.from([0, 255, 0, 1, 2, 0]));
    expect((await shop.cli(["run", "Look at @pic.bin"])).exit).toBe(0);
    const all = asked(server).flat().join("\n");
    expect(all).toContain("pic.bin: this file is no text");
    expect(all).not.toContain("digest");
  });

  it("gives what `read` gives: no credential, and a digest with which the model can edit at once", async () => {
    const key = `ghp_${"a1B2".repeat(9)}`;
    put("notes.txt", "");
    const server = await shop.scene([
      calls(
        call("c1", "edit"),
        args({ path: "conf.txt", edits: [{ old: "port 1", text: "port 2" }] }),
      ),
      says(text("Έγινε.")),
    ]);
    put("conf.txt", `port 1\ntoken ${key}\n`);
    shop.git("add", ".");
    shop.git("commit", "--quiet", "-m", "conf");
    put("conf.txt", `port 1\ntoken ${key}\nend\n`);
    const said = await shop.cli(["run", "--mode", "accept-edits", "Look at @conf.txt and @diff"]);
    expect(said.exit).toBe(0);
    expect(attached(server)).toHaveLength(2);
    expect(
      server.player.requests.map(({ request }) => JSON.stringify(request)).join(),
    ).not.toContain(key);
    expect(attached(server).every((one) => one.includes("[key removed]"))).toBe(true);
    expect(readFileSync(shop.inProject("conf.txt"), "utf8")).toBe(`port 2\ntoken ${key}\nend\n`);
  });

  it("leaves closed files out of @diff, also new ones, and tells only the person that they are there", async () => {
    const server = await shop.scene([says(text("Ναι.")), says(text("Ναι."))]);
    put(".env", "TOKEN=old-one\n");
    shop.git("add", "-f", ".env");
    shop.git("commit", "--quiet", "-m", "by mistake");
    put(".env", "TOKEN=must-not-leak\n");
    put(".env.local", "TOKEN=nor-this\n");
    put("a.txt", "ένα\nδύο\n");
    const said = await shop.cli(["run", "Review @diff"]);
    expect(said.err).toContain("(1 file; 2 left out, because a rule closes them)");
    expect(attached(server)[0]).toContain("+δύο");
    put("a.txt", "ένα\n");
    const none = await shop.cli(["run", "Review @diff"]);
    expect(none.err).toContain("@diff is not attached; 2 left out, because a rule closes them");
    const all = asked(server).flat().join("\n");
    for (const secret of ["leak", "nor-this", "old-one"]) expect(all).not.toContain(secret);
    expect(attached(server).join("\n")).not.toContain(".env");
  });

  it("starts no program that the repository names, and says what git says when there is none", async () => {
    const server = await shop.scene([says(text("Ναι.")), says(text("Ναι.")), says(text("Ναι."))]);
    const mark = shop.inProject("began");
    shop.git("config", "diff.external", `touch '${mark}' #`);
    shop.git("config", "diff.own.textconv", `touch '${mark}' #`);
    put(".gitattributes", "*.txt diff=own\n");
    put("a.txt", "ένα\nδύο\n");
    expect((await shop.cli(["run", "Review @diff"])).exit).toBe(0);
    expect(attached(server)[0]).toContain("+δύο");
    expect(existsSync(mark)).toBe(false);
    shop.git("add", ".");
    shop.git("commit", "--quiet", "-m", "all");
    expect((await shop.cli(["run", "Review @staged"])).err).toContain(
      "@staged is empty: nothing is changed",
    );
    rmSync(shop.inProject(".git"), { recursive: true });
    expect((await shop.cli(["run", "Review @diff"])).err).toMatch(
      /@diff is not attached: .*not a git repository/,
    );
    expect(attached(server)).toHaveLength(1);
  });

  it("shows everything since the work went away from another branch, and only the files that are named", async () => {
    const server = await shop.scene([1, 2, 3, 4].map(() => says(text("Ναι."))));
    shop.git("switch", "--quiet", "-c", "work");
    put("src/one.ts", "η πρώτη αλλαγή\n");
    shop.git("add", ".");
    shop.git("commit", "--quiet", "-m", "work");
    put("a.txt", "ένα\nκαι αυτό\n");
    // What the other branch has got meanwhile is no change of this work.
    shop.git("worktree", "add", "--quiet", "../other", "main");
    writeFileSync(join(shop.root, "../other/theirs.txt"), "δικό τους\n");
    execFileSync("git", ["-C", join(shop.root, "../other"), "add", "."]);
    execFileSync("git", [
      "-C",
      join(shop.root, "../other"),
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.org",
      "commit",
      "-qm",
      "x",
    ]);
    const all = await shop.cli(["run", "Review @diff:main"]);
    expect(all.err).toContain("attached what is changed since main (2 files)");
    expect(attached(server)[0]).toContain("+η πρώτη αλλαγή");
    expect(attached(server)[0]).toContain("+και αυτό");
    expect(attached(server)[0]).not.toContain("theirs");
    expect((await shop.cli(["run", 'Review @"diff:main -- src/**"'])).err).toContain(
      "since main (1 file)",
    );
    for (const [word, why] of [
      ["@diff:nowhere", 'git knows no branch and no commit "nowhere"'],
      ["@diff:--output=x", 'git knows no branch and no commit "--output=x"'],
    ])
      expect((await shop.cli(["run", `Review ${word}`])).err).toContain(why);
    expect(existsSync(shop.inProject("x"))).toBe(false);
    shop.git("worktree", "remove", "--force", "../other");
  });

  it("shows what is staged before the first commit", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    rmSync(shop.inProject(".git"), { recursive: true });
    shop.git("init", "--quiet");
    put("a.txt", "η πρώτη\n");
    shop.git("add", "a.txt");
    expect((await shop.cli(["run", "Review @diff"])).exit).toBe(0);
    expect(attached(server)[0]).toContain("+η πρώτη");
  });

  it("means the changes also where a file is called so, and that file with its folder before it", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    put("diff", "ένα αρχείο με αυτό το όνομα\n");
    put("a.txt", "ένα\nδύο\n");
    expect((await shop.cli(["run", "Look at @diff and @./diff"])).exit).toBe(0);
    const [changes, file, ...more] = attached(server);
    expect(changes).toContain("+δύο");
    expect(changes).not.toContain("ένα αρχείο με αυτό το όνομα");
    expect(file).toContain("ένα αρχείο με αυτό το όνομα");
    expect(more).toEqual([]);
  });

  it("shows in @diff what is gone, and says to the person what had no room", async () => {
    const server = await shop.scene([says(text("Ναι.")), says(text("Ναι."))]);
    rmSync(shop.inProject("a.txt"));
    expect((await shop.cli(["run", "Review @diff"])).err).toContain("(1 file)");
    expect(attached(server)[0]).toContain("-ένα");
    put("a.txt", Array.from({ length: 9_000 }, (_, at) => `line ${at} of it\n`).join(""));
    expect((await shop.cli(["run", "Review @diff"])).err).toMatch(
      /\(1 file; \d+ lines of it had no room\), about/,
    );
  });

  it("gives all of them a fifth of what the model can read, with the beginning of what is longer", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    // 128,000 tokens at once, so 25,600 for the three together.
    const long = Array.from({ length: 6_000 }, (_, at) => `line ${at} of a long file`).join("\n");
    for (const name of ["one.txt", "two.txt", "three.txt", "four.txt"]) put(name, `${long}\n`);
    const said = await shop.cli(["run", "Look at @one.txt @two.txt @three.txt and @four.txt"]);
    expect(said.exit).toBe(0);
    const told = [...said.err.matchAll(/about ([\d,]+) tokens/g)].map(([, n = ""]) =>
      Number(n.replaceAll(",", "")),
    );
    expect(told.length).toBeGreaterThan(1);
    expect(told.reduce((sum, one) => sum + one, 0)).toBeLessThanOrEqual(25_600 + 64 * told.length);
    for (const one of attached(server)) expect(one).toMatch(/\[more: read from \d+\]\n<\/notice>$/);
    const [, last] = /lines 1-(\d+) of 6000/.exec(attached(server)[0] ?? "") ?? [];
    expect(attached(server)[0]).toContain(`[more: read from ${Number(last) + 1}]`);
  });

  it("comes before the words that a person sends to a task at work", async () => {
    const server = await shop.scene([bash("touch x"), says(text("Ναι."))]);
    put("late.txt", "αυτό ήρθε αργότερα\n");
    const one = new Opened(shop);
    await one.desk.open(undefined);
    const working = one.desk.submit("Φτιάξε το x");
    await one.asks();
    await one.desk.submit("Δες και το @late.txt");
    one.answers(true);
    await working;
    expect(one.lines.join("\n")).toMatch(
      /note: attached late\.txt \(lines 1-1 of 1\), about \d+ tokens/,
    );
    await one.desk.close(5_000);
    await one.kernel.close();
    const last = asked(server).at(-1) ?? [];
    const at = last.findIndex((one) => one.includes("αυτό ήρθε αργότερα"));
    expect(at).toBeGreaterThan(0);
    expect(last[at + 1]).toContain("Δες και το @late.txt");
    expect(attached(server)).toHaveLength(1);
  });

  it("gives a folder with ten thousand names a short list", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    const folder = shop.inProject("crowd");
    mkdirSync(folder, { recursive: true });
    for (let one = 0; one < 10_000; one += 1) writeFileSync(`${folder}/n${one}.txt`, "x\n");
    expect((await shop.cli(["run", "List @crowd/"])).exit).toBe(0);
    const all = asked(server).flat().join("\n");
    expect(all).toContain("[more names are there]");
    expect(all.length).toBeLessThan(20_000);
  });

  it("finds a name with an accent in either spelling", async () => {
    const server = await shop.scene([says(text("Ναι.")), says(text("Ναι."))]);
    put("σημειώσεις.md", "ναι, το βρήκα\n");
    for (const form of ["NFC", "NFD"] as const) {
      expect((await shop.cli(["run", `Read @${"σημειώσεις.md".normalize(form)}`])).exit).toBe(0);
    }
    expect(asked(server).flat().join("\n").split("ναι, το βρήκα").length - 1).toBe(2);
  });
});
