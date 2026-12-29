/** `commit-words`: the words for a commit or a pull request. The project, git, the kernel and the run are real, and the model is played. */
import { writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { wordsIn } from "../src/commands/commit-words.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const put = (name: string, content: string) => writeFileSync(shop.inProject(name), content);
const words = (title: string, more = "") =>
  says(text(`Διάβασα την αλλαγή.\n${JSON.stringify({ title, text: more })}`));
const heard = (server: Awaited<ReturnType<Workshop["scene"]>>) =>
  server.player.requests.map(({ request }) => request.messages.map((one) => one.text).join("\n"));

describe("commit-words", () => {
  it("writes only the words, from what is staged and in the form of the last commits, and commits nothing", async () => {
    const server = await shop.scene([words("a: δύο", "Γιατί το ένα δεν έφτανε.")]);
    put("a.txt", "δύο\n");
    shop.git("add", "a.txt");
    put("a.txt", "τρία, not staged\n");
    const before = shop.git("rev-parse", "HEAD");
    const said = await shop.cli(["commit-words"]);
    expect([said.exit, said.out]).toEqual([0, "a: δύο\n\nΓιατί το ένα δεν έφτανε.\n"]);
    const [asked = ""] = heard(server);
    expect(asked).toContain("+δύο");
    expect(asked).not.toContain("not staged");
    expect(asked).toContain('["first"]');
    expect(asked).toContain("Write the words of a commit");
    // It can read and look for something, and nothing else.
    const [{ request } = { request: { tools: [] } }] = server.player.requests;
    expect(JSON.stringify(request)).not.toMatch(/"(bash|write|edit)"/);
    expect(shop.git("rev-parse", "HEAD")).toBe(before);
    expect(shop.git("status", "--porcelain")).toBe("MM a.txt\n");
  });

  it("writes them for a pull request when a BASE is named, with what the project says about commits", async () => {
    const server = await shop.scene([words("Everything")]);
    put("CONTRIBUTING.md", "Titles are short.\n");
    shop.git("add", ".");
    shop.git("commit", "--quiet", "-m", "rules");
    shop.git("switch", "--quiet", "-c", "work");
    put("b.txt", "work\n");
    shop.git("add", ".");
    shop.git("commit", "--quiet", "-m", "work");
    const said = await shop.cli(["commit-words", "main", "--json"]);
    expect(JSON.parse(said.out)).toMatchObject({ title: "Everything", text: "", unread: [] });
    const [asked = ""] = heard(server);
    expect(asked).toContain("a pull request for this change: @diff:main");
    expect(asked).toContain("+work");
    expect(asked).toContain("Titles are short.");
  });

  it("asks nobody when nothing is staged, and says what to do", async () => {
    const server = await shop.scene([words("never")]);
    put("a.txt", "δύο\n");
    const said = await shop.cli(["commit-words"]);
    expect([said.exit, said.out]).toEqual([2, ""]);
    expect(said.err).toContain("nothing is staged");
    put("a.txt", "ένα\n");
    const same = await shop.cli(["commit-words", "main"]);
    expect([same.exit, same.err]).toEqual([
      2,
      expect.stringContaining("nothing is changed since main"),
    ]);
    expect((await shop.cli(["commit-words", "a..b"])).err).toContain("name one branch");
    expect(server.player.requests).toEqual([]);
  });

  it("gives git nothing to commit when the answer has no words", async () => {
    await shop.scene([says(text("I would call it a change."))]);
    put("a.txt", "δύο\n");
    shop.git("add", "a.txt");
    const said = await shop.cli(["commit-words"]);
    expect(said.out).toBe("");
    expect(said.exit).not.toBe(0);
    expect(said.err).toContain("no words that can be used");
  });
});

describe("the words in an answer", () => {
  const answer = (title: unknown, more: unknown) => JSON.stringify({ title, text: more });

  it("are those of the last such line, because the change can have one in it too", () => {
    expect(wordsIn(`${answer("from the file", "")}\nso:\n${answer("mine", "x")}`)).toEqual({
      ...{ title: "mine", text: "x" },
    });
  });

  it("name nobody as the author but the one whom git names", () => {
    const more = [
      ...["What has changed.", "", "Co-Authored-By: Somebody <s@example.org>"],
      ...["🤖 Generated with a tool", "Signed-off-by: Somebody", "", "", "", "The end."],
    ];
    expect(wordsIn(answer("t", more.join("\n")))?.text).toBe("What has changed.\n\nThe end.");
    expect(wordsIn(answer("Co-authored-by: Somebody", ""))).toBeNull();
  });

  it("have one line as the title and no sign that nobody sees", () => {
    expect(wordsIn(answer("one\u202e\ntwo", "a\u200bb  \n"))).toEqual({ title: "one", text: "ab" });
  });

  it.each([
    ["no JSON", "a title"],
    ["a title that is no text", answer(7, "")],
    ["a text that is no text", answer("a", 7)],
    ["an empty title", answer(" ", "a")],
    ["half of a line", '{"title": "a", "text": '],
  ])("are none in %s", (_name, said) => {
    expect(wordsIn(said)).toBeNull();
  });
});
