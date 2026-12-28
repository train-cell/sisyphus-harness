/**
 * `check-changes`, `commit-words` and `ci-file` where a project is not as tidy as in their own tests: names that mean something to the harness, very
 * many files, work that no branch has yet. The project, git, the kernel and the runs are real, and the model is played.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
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

type Server = Awaited<ReturnType<Workshop["scene"]>>;
const put = (name: string, content: string) => {
  mkdirSync(dirname(shop.inProject(name)), { recursive: true });
  writeFileSync(shop.inProject(name), content);
};
const commit = (words: string) => {
  shop.git("add", "--all");
  shop.git("commit", "--quiet", "--message", words);
};
const found = (...findings: object[]) => says(text(JSON.stringify({ findings })));
const words = (title: string) => says(text(JSON.stringify({ title, text: "" })));
const heard = (server: Server) =>
  server.player.requests.map(({ request }) => request.messages.map((one) => one.text).join("\n"));

describe("what others have named", () => {
  it("brings no file along when the first line of an earlier commit has a word with @ in it", async () => {
    const server = await shop.scene([words("a: two")]);
    put("plan.txt", "what nobody has asked for\n");
    commit("Read @plan.txt first");
    put("a.txt", "δύο\n");
    shop.git("add", "a.txt");
    const said = await shop.cli(["commit-words"]);
    expect([said.exit, said.out]).toEqual([0, "a: two\n"]);
    const [asked = ""] = heard(server);
    expect(asked).toContain("+δύο");
    expect(asked).toContain("plan.txt first");
    expect(asked).not.toContain("what nobody has asked for");
    expect(said.err).not.toContain("plan.txt");
  });

  it("brings no file along when a branch of a stack has such a name", async () => {
    const server = await shop.scene([found()]);
    put("plan.txt", "what nobody has asked for\n");
    commit("plan");
    shop.git("switch", "--quiet", "-c", "@plan.txt");
    put("a.txt", "δύο\n");
    commit("work");
    const said = await shop.cli(["check-changes", "--stack"]);
    expect(said.out).toContain("@plan.txt, on main");
    const [asked = ""] = heard(server);
    expect(asked).toContain("+δύο");
    expect(asked).not.toContain("what nobody has asked for");
  });

  it("gives no key away that stands in the first line of an earlier commit", async () => {
    const server = await shop.scene([words("a: two")]);
    const key = ["sk", "ant", "api03", "aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3z"].join("-");
    put("b.txt", "b\n");
    commit(`Use api_key=${key} for now`);
    put("a.txt", "δύο\n");
    shop.git("add", "a.txt");
    expect((await shop.cli(["commit-words"])).exit).toBe(0);
    const [asked = ""] = heard(server);
    expect(asked).toContain("for now");
    expect(asked).not.toContain(key);
  });
});

describe("a stack", () => {
  it("says when there is work that no branch has yet, because nobody reads it", async () => {
    await shop.scene([found(), found()]);
    shop.git("switch", "--quiet", "-c", "low");
    put("b.txt", "low\n");
    commit("low");
    const clean = await shop.cli(["check-changes", "--stack"]);
    expect(clean.err).not.toContain("not committed");
    put("c.txt", "new\n");
    const said = await shop.cli(["check-changes", "--stack"]);
    expect(said.err).toContain(
      "! what is not committed belongs to no branch, so nobody reads it here",
    );
    expect(said.exit).toBe(0);
  });

  it("names the branch that is checked out when two names stand for one commit", async () => {
    await shop.scene([found()]);
    shop.git("switch", "--quiet", "-c", "work");
    put("b.txt", "work\n");
    commit("work");
    shop.git("branch", "a-copy-for-safety");
    const { parts } = JSON.parse((await shop.cli(["check-changes", "--stack", "--json"])).out);
    expect(parts.map(({ branch }: { branch: string }) => branch)).toEqual(["work"]);
  });
});

describe("a change of very many files", () => {
  it("is read, and put in order, although their names are longer than one command may be", async () => {
    const server = await shop.scene([found()]);
    const long = "long-name-".repeat(20);
    const names = Array.from({ length: 6_000 }, (_, at) => `d${at % 50}/${long}${at}.txt`);
    for (const name of names) put(name, "1\n");
    commit("many");
    for (const name of names) put(name, "2\n");
    const read = await shop.cli(["check-changes"]);
    expect(read.err).not.toContain("E2BIG");
    expect([read.exit, server.player.requests.length]).toEqual([0, 1]);
    const said = await shop.cli(["check-changes", "--files", "--json"]);
    expect(said.exit, said.err).toBe(0);
    expect(JSON.parse(said.out).files).toHaveLength(6_000);
  }, 120_000);
});

describe("words that go together with others", () => {
  it("are refused when one of them would do nothing", async () => {
    await shop.scene([found()]);
    for (const extra of [
      ["--most", "3"],
      ["--model", "replay/replay-model"],
      ["--max-cost", "1"],
      ["--local-only"],
    ]) {
      const said = await shop.cli(["check-changes", "--files", ...extra]);
      expect([said.exit, said.err]).toEqual([
        2,
        expect.stringContaining("--files asks no model, so it does not go with"),
      ]);
    }
  });
});

describe("commit-words", () => {
  it("says when whoever wrote them was not given all of the change, and when the first line is long", async () => {
    await shop.scene([words("a: ".padEnd(90, "x")), words("a: two")]);
    put("a.txt", Array.from({ length: 60_000 }, (_, at) => `line ${at}`).join("\n"));
    shop.git("add", "a.txt");
    const said = await shop.cli(["commit-words"]);
    expect(said.exit, said.err).toBe(0);
    expect(said.err).toMatch(
      /! whoever wrote this was not given all of the change: \d+ lines of it had no room/u,
    );
    expect(said.err).toContain("! the first line has 90 signs, and many places show 72");
    const short = await shop.cli(["commit-words"]);
    expect(short.err).not.toContain("many places show");
  });

  it("takes the form of the commits and not of the merges between them", async () => {
    const server = await shop.scene([words("b: two")]);
    shop.git("switch", "--quiet", "-c", "side");
    put("b.txt", "side\n");
    commit("b: side");
    shop.git("switch", "--quiet", "main");
    shop.git("merge", "--quiet", "--no-ff", "-m", "Merge branch side", "side");
    put("b.txt", "two\n");
    shop.git("add", "b.txt");
    await shop.cli(["commit-words"]);
    const [asked = ""] = heard(server);
    expect(asked).toContain("b: side");
    expect(asked).not.toContain("Merge branch");
  });
});

describe("the words in an answer over several lines", () => {
  it("are read when a model has written its JSON for a person", () => {
    const said = JSON.stringify({ title: "a: two", text: "Why {this}.\nAnd that." }, null, 2);
    const wanted = { title: "a: two", text: "Why {this}.\nAnd that." };
    expect(wordsIn(said)).toEqual(wanted);
    expect(wordsIn(`I have read it.\n\`\`\`json\n${said}\n\`\`\`\n`)).toEqual(wanted);
    const earlier = JSON.stringify({ title: "from the change", text: "" });
    expect(wordsIn(`${earlier}\n${said}`)).toEqual(wanted);
  });
});
