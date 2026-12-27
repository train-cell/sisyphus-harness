/** `@` in a goal: the file that the person names goes to the model as evidence, read the way `read` reads it (extras §1). */
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { Workshop } from "./support/workshop.ts";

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

describe("a file that a goal names with @", () => {
  it("goes to the model as evidence before its first answer, and the goal stays as written", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    put("src/a.ts", "export const a = 1;\nexport const b = 2;\n");
    const goal = "Explain @src/a.ts to me";
    expect((await shop.cli(["run", goal])).exit).toBe(0);
    const [first = []] = asked(server);
    expect(first).toContain(goal);
    const notice = first.find((one) => one.includes("src/a.ts") && !one.includes(goal));
    expect(notice).toBeDefined();
    expect(notice).toContain("lines 1-2 of 2");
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
    expect(all).toContain("δύο\nτρία");
    expect(all).not.toContain("ένα\n");
    expect(all).not.toContain("τέσσερα");
  });

  it("names a folder with its names two levels down and no contents", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    put("docs/one.md", "secret body one\n");
    put("docs/sub/two.md", "secret body two\n");
    put("docs/sub/deep/three.md", "secret body three\n");
    expect((await shop.cli(["run", "What is in @docs/"])).exit).toBe(0);
    const all = asked(server).flat().join("\n");
    expect(all).toContain("one.md");
    expect(all).toContain("sub/two.md");
    expect(all).not.toContain("deep/three.md");
    expect(all).not.toContain("secret body");
  });

  it("names what is changed and not committed with @diff, and what is staged with @staged", async () => {
    const server = await shop.scene([says(text("Ναι.")), says(text("Ναι."))]);
    put("a.txt", "ένα\nνέα γραμμή\n");
    expect((await shop.cli(["run", "Review @diff"])).exit).toBe(0);
    const diff = asked(server).flat().join("\n");
    expect(diff).toContain("νέα γραμμή");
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

  it("is no attachment inside a word, in a mail address, or as a package name", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    for (const goal of [
      "write to someone@example.com",
      "the types of @types/node are not here",
      "a word@something is no file",
    ]) {
      expect((await shop.cli(["run", goal])).exit, goal).toBe(0);
    }
    const all = asked(server).flat().join("\n");
    expect(all).not.toContain("Attached");
    expect(all).not.toContain("evidence");
  });

  it("is refused in one line to the person, and never named to the model, when a rule closes the file", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    put(".env", "TOKEN=should-not-leak\n");
    const said = await shop.cli(["run", "Read @.env please"]);
    expect(said.exit).toBe(0);
    expect(said.err).toContain("not read");
    expect(
      said.err
        .trim()
        .split("\n")
        .filter((line) => line.includes(".env")),
    ).toHaveLength(1);
    // The goal itself goes to the model as written, and names the file: only what is said besides it may not.
    const others = asked(server)
      .flat()
      .filter((one) => one !== "Read @.env please");
    expect(others.join("\n")).not.toContain("should-not-leak");
    expect(others.join("\n")).not.toContain(".env");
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
    expect(said.err).toContain("has 4 lines");
    expect(said.err).toContain("the lines 9-12 are not there");
    expect(
      asked(server)
        .flat()
        .filter((one) => one.includes("Attached by the person")),
    ).toHaveLength(0);
  });

  it("gives a folder whose inner folders hold names a count of the rest that is never negative", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    for (let one = 0; one < 12; one += 1) {
      put(`nest/d${String(one).padStart(2, "0")}/x.md`, "a\n");
      put(`nest/d${String(one).padStart(2, "0")}/y.md`, "b\n");
      put(`nest/d${String(one).padStart(2, "0")}/z.md`, "c\n");
    }
    expect((await shop.cli(["run", "List @nest/"])).exit).toBe(0);
    const all = asked(server).flat().join("\n");
    expect(all).toContain("and 7 more");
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
    expect(said.err).toContain("8 of 9");
    const all = asked(server).flat().join("\n");
    expect(all.split("κείμενο many/").length - 1).toBe(8);
  });

  it("is told as a file that is no text by its mark, without its bytes", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    put("pic.bin", Buffer.from([0, 255, 0, 1, 2, 0]));
    expect((await shop.cli(["run", "Look at @pic.bin"])).exit).toBe(0);
    const all = asked(server).flat().join("\n");
    expect(all).toContain("pic.bin");
    expect(all).toContain("not text");
  });

  it("gives a folder with ten thousand names a short list", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    const folder = shop.inProject("crowd");
    mkdirSync(folder, { recursive: true });
    for (let one = 0; one < 10_000; one += 1) writeFileSync(`${folder}/n${one}.txt`, "x\n");
    expect((await shop.cli(["run", "List @crowd/"])).exit).toBe(0);
    const all = asked(server).flat().join("\n");
    expect(all).toMatch(/and \d[\d,]* more/);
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
