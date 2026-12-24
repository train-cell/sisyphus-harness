/** `import` and `import home` with made-up folders (plan §7.7). Nothing here looks into the home folder of the person. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { folderWith, removeFolders } from "../../importers/test/support/folder.ts";
import { type Around, cli, type Reply } from "./support/terminal.ts";

afterEach(removeFolders);

const key = ["sk", "ant", "api03", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4"].join("-");
const project = () =>
  folderWith({
    "AGENTS.md": "# Κανόνες\nΓράφε απλά.\n",
    ".claude/skills/release/SKILL.md": "---\nname: release\ndescription: Makes a release\n---\nx\n",
    ".claude/commands/fix.md": "---\ndescription: Fixes a bug\n---\nFix $ARGUMENTS\n",
    ".mcp.json": JSON.stringify({
      mcpServers: { docs: { command: "docs-server", env: { API_KEY: key } } },
    }),
  });

describe("import", () => {
  it("shows what a project has, and writes nothing", async () => {
    const root = project();
    const { exit, out } = await cli(["import", root]);
    expect(exit).toBe(0);
    for (const part of [
      "AGENTS.md",
      "release",
      "Makes a release",
      "/fix",
      "docs",
      "without API_KEY",
    ])
      expect(out).toContain(part);
    expect(out).not.toContain(key);
    const { json } = await cli(["import", "--json"], { cwd: root });
    expect(json()).toMatchObject({
      root,
      skills: [{ name: "release" }],
      servers: [{ name: "docs", without: ["API_KEY"] }],
    });
  });

  it("says when there is nothing, and refuses what is no folder", async () => {
    const root = folderWith({ "a.txt": "x" });
    expect((await cli(["import", root])).out).toContain("has nothing for agents");
    expect((await cli(["import", join(root, "a.txt")])).exit).toBe(2);
  });
});

describe("import home", () => {
  const HOME_FILES = {
    ".claude/CLAUDE.md": "Απάντα στα ελληνικά.\n",
    ".codex/AGENTS.md": `Use the key ${key}\n`,
    ".claude/skills/notes/SKILL.md": "---\nname: notes\ndescription: Σημειώσεις\n---\nx\n",
  };
  function around(more: Around = {}) {
    const [home, appHome] = [folderWith(HOME_FILES), folderWith({})];
    return { home, appHome, around: { ...more, env: { HOME: home, APP_HOME: appHome } } };
  }

  it("only lists where nobody can be asked", async () => {
    const { appHome, around: at } = around();
    const { exit, out } = await cli(["import", "home"], at);
    expect(exit).toBe(0);
    expect(out).toContain(".claude/CLAUDE.md");
    expect(out).not.toContain(key);
    expect(existsSync(join(appHome, "instructions"))).toBe(false);
  });

  it("copies exactly what got a yes, and shows each before the question", async () => {
    const { appHome, around: at } = around({
      isTerminal: true,
      replies: ["ναι", "n", ""].map((line): Reply => ["Copy this one?", line]),
    });
    const { exit, out, err } = await cli(["import", "home"], at);
    expect(exit).toBe(0);
    expect(err).toContain("Απάντα στα ελληνικά.");
    expect(err).toContain("1 of 3");
    expect(out + err).not.toContain(key);
    expect(err.match(/Copy this one\?/g)?.length).toBeGreaterThanOrEqual(3);
    expect(out.match(/✓/g)).toHaveLength(1);
    const again = await cli(["import", "home", "--json"], at);
    const { items } = again.json() as { items: { state: string; to: string }[] };
    expect(items.filter(({ state }) => state === "same")).toHaveLength(1);
    const same = items.find(({ state }) => state === "same");
    expect(readFileSync(join(appHome, same?.to ?? ""), "utf8")).toContain("Απάντα");
  });

  it("copies nothing when the person leaves in the middle", async () => {
    const { appHome, around: at } = around({
      isTerminal: true,
      replies: [["Copy this one?", "y\n\u0004"]],
    });
    const { out } = await cli(["import", "home"], at);
    expect(out).toContain("Nothing was copied");
    expect(existsSync(join(appHome, "instructions"))).toBe(false);
  });

  it("copies a named item without a question, and refuses an ID that means nothing now", async () => {
    const { around: at } = around();
    const { items } = (await cli(["import", "home", "--json"], at)).json() as {
      items: { id: string; kind: string }[];
    };
    const skill = items.find(({ kind }) => kind === "skill")?.id ?? "";
    const { exit, json } = await cli(["import", "home", "--copy", skill, "--json"], at);
    expect([exit, json()]).toEqual([0, { copied: [{ id: skill, result: "copied" }] }]);
    const wrong = await cli(["import", "home", "--copy", "nothing", "--copy", skill], at);
    expect(wrong.exit).toBe(1);
    expect(wrong.out).toContain("already there");
  });
});
