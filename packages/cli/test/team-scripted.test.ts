/** A script of the person leads the agents (plan §8.3), with the real program and a real kernel. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { at, flat, runsIn, switchOn } from "./support/team.ts";
import { Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
  await switchOn(shop, "scripted");
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const RUN = ["run", "Κάνε ό,τι λέει το σενάριο", "--mode", "accept-edits", "--script", "lead.js"];
const script = (lines: string) => writeFileSync(shop.inProject("lead.js"), lines);
const branch = () =>
  shop
    .git("branch", "--format=%(refname:short)")
    .split("\n")
    .find((name) => name !== "main" && name !== "");

describe("a script", () => {
  it("asks agents, uses what they answer, and its last value is the answer of the task", async () => {
    const server = await shop.scene([
      at("nothing changed", says(text("α β γ"))),
      at("nothing changed", writes("words/α.txt", "α\n", "w1")),
      at("words/α.txt", says(text("έγραψα α"))),
      at("nothing changed", writes("words/β.txt", "β\n", "w2")),
      at("words/β.txt", says(text("έγραψα β"))),
    ]);
    script(`
      const found = await tools.agent("Ποια γράμματα;");
      const said = [];
      for (const letter of found.text.split(" ").slice(0, 2)) {
        const { ok, text } = await tools.agent({
          task: "Γράψε το " + letter,
          scope: ["words/" + letter + ".txt"],
        });
        said.push(ok + ": " + text);
      }
      const both = await tools.check("test -f words/α.txt && test -f words/β.txt");
      await tools.say("και τα δύο: " + both.ok);
      return said.join(", ");
    `);
    const ran = await shop.cli([...RUN, "--check", "test -f words/β.txt"]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(server.player.requests.map(({ matched }) => matched)).toEqual(Array(5).fill(true));
    expect(flat(ran)).toContain("και τα δύο: true");
    expect(flat(ran)).toContain("true: έγραψα α, true: έγραψα β");
    expect(shop.git("show", `${branch()}:words/α.txt`)).toBe("α\n");
    // The script itself is no part of the work, and the project of the person is as it was.
    expect(shop.git("status", "--porcelain").trim()).toBe("?? lead.js");
    const [lead, ...agents] = await runsIn(shop);
    expect([lead?.state, agents.length]).toEqual(["succeeded", 3]);
  });

  it("does what the guide shows", async () => {
    const guide = new URL("../../../docs/guides/CLI.md", import.meta.url);
    const [, lines = ""] =
      /^```js lead\.js\n([\s\S]*?)^```$/m.exec(readFileSync(guide, "utf8")) ?? [];
    await shop.scene([
      at("nothing changed", says(text("docs/a.md\ndocs/β.md\n"))),
      at("in docs/a.md", writes("docs/a.md", "--quick\n", "w1")),
      at("in docs/β.md", writes("docs/β.md", "--quick\n", "w2")),
      at("docs/a.md", says(text("Το α."))),
      at("docs/β.md", says(text("Το β."))),
    ]);
    mkdirSync(shop.inProject("docs"));
    script(lines);
    const ran = await shop.cli(RUN);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).toContain("2 of 2 files. Is it there? true");
  });

  it("that breaks ends the task, says where, and keeps what was taken", async () => {
    await shop.scene([
      at("nothing changed", writes("x.txt", "x\n", "w1")),
      at("x.txt", says(text("έγραψα x"))),
    ]);
    script(`
      await tools.agent({ task: "Γράψε το x", scope: ["x.txt"] });
      const none = undefined;
      return none.text;
    `);
    const ran = await shop.cli(RUN);
    expect(ran.exit, flat(ran)).toBe(1);
    expect(flat(ran)).toContain("the script has stopped: TypeError");
    expect(flat(ran)).toContain("failed: script failed");
    expect(shop.git("show", `${branch()}:x.txt`)).toBe("x\n");
  });

  it("reaches no file, no program and no network", async () => {
    const server = await shop.scene([says(text("Κανείς δεν με ρώτησε."))]);
    script(`
      const names = ["process", "require", "fetch", "Deno", "Bun", "WebSocket"];
      return names.filter((name) => typeof globalThis[name] !== "undefined").join(",") || "τίποτα";
    `);
    const ran = await shop.cli(RUN);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).toContain("τίποτα");
    expect(server.player.requests).toHaveLength(0);
  });
});
