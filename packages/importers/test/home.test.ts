/** The settings of other agents in a made-up home folder: preview first, then copies of what was named (plan §7.7). */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { copyItems, type HomePreview, previewHome } from "../src/index.ts";
import { folderWith, removeFolders } from "./support/folder.ts";

afterEach(removeFolders);
const RANDOM = ["q8Zr", "T2vW9x", "K4mN7p"].join("");
const skill = (name: string, more = "# How\n") =>
  `---\nname: ${name}\ndescription: Does ${name}.\n---\n${more}`;

function home() {
  const root = folderWith({
    ".claude/CLAUDE.md": `Γράφε ελληνικά.\nmy token: ${RANDOM}\n@./more.md\n`,
    ".claude/more.md": "Short answers.\n",
    ".claude/skills/fix/SKILL.md": skill("fix"),
    ".claude/skills/fix/scripts/run.sh": "echo γεια\n",
    ".claude/skills/fix/.env": `A=${RANDOM}\n`,
    ".claude/skills/leak/SKILL.md": skill("leak"),
    ".claude/skills/leak/call.py": `token = "${RANDOM}"\n`,
    ".claude/commands/git/undo.md": "Undo the last commit.\n",
    ".claude.json": JSON.stringify({
      userID: "a private value",
      history: ["a private question"],
      mcpServers: {
        files: { command: "node", args: ["x.js"], env: { API_KEY: RANDOM, MODE: "a" } },
      },
    }),
    ".codex/AGENTS.md": "Use pnpm.\n",
    ".codex/prompts/undo.md": "Another undo.\n",
    ".codex/config.toml": "[mcp_servers.x]\n",
    ".agents/skills/plan/SKILL.md": skill("plan"),
  });
  chmodSync(join(root, ".claude/skills/fix/scripts/run.sh"), 0o755);
  // Many people keep one skill and link to it.
  symlinkSync(join(root, ".agents/skills/plan"), join(root, ".claude/skills/plan"));
  return root;
}

const files = (root: string): string[] =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
    .sort();
const contents = (root: string) =>
  files(root).map((name) => [name, readFileSync(join(root, name), "utf8")]);
const idOf = (preview: HomePreview, start: string): string =>
  preview.items.find(({ id }) => id.startsWith(start))?.id ?? `no ${start}`;

describe("the preview", () => {
  it("shows each item with its place, and writes nothing", async () => {
    const [from, to] = [home(), folderWith({})];
    const before = contents(from);
    const { items, notes } = await previewHome(from, to);
    expect(items.map(({ id, from, to, state }) => [id.split("@")[0], from, to, state])).toEqual([
      ["instructions:claude:claude", ".claude/CLAUDE.md", "instructions/claude.md", "new"],
      ["skill:claude:fix", ".claude/skills/fix", "skills/fix", "new"],
      ["skill:claude:plan", ".claude/skills/plan", "skills/plan", "new"],
      ["command:claude:git:undo", ".claude/commands/git/undo.md", "commands/git/undo.md", "new"],
      ["server:claude:files", ".claude.json", "config/mcp.json", "new"],
      ["instructions:codex:codex", ".codex/AGENTS.md", "instructions/codex.md", "new"],
      ["command:codex:undo", ".codex/prompts/undo.md", "commands/undo.md", "new"],
    ]);
    const all = JSON.stringify({ items, notes });
    for (const secret of [RANDOM, "private value", "private question"])
      expect(all).not.toContain(secret);
    expect(items[0]?.preview).toContain("Γράφε ελληνικά.");
    expect(items[0]?.preview).toContain("Short answers.");
    expect(items[0]?.notes).toEqual(["a credential was left out (line 2)"]);
    expect(items[1]?.notes).toEqual([".env holds credentials and is left out"]);
    expect(items[4]?.notes[0]).toContain("API_KEY is left out");
    const told = notes.map(({ path, text }) => `${path}: ${text}`).join("\n");
    expect(told).toContain(
      ".claude/skills/leak/call.py: line 1 has a credential, so the skill is not copied",
    );
    expect(told).toContain(".codex/config.toml: its MCP servers are not read");
    expect(contents(from)).toEqual(before);
    expect(files(to)).toEqual([]);
  });

  it("of an empty home is empty", async () => {
    expect(await previewHome(folderWith({}), folderWith({}))).toEqual({ items: [], notes: [] });
  });
});

describe("a copy", () => {
  it("of each kind begins a home that is not there yet, for the person alone", async () => {
    const from = home();
    for (const one of ["instructions:claude", "skill:claude:fix", "server:claude"]) {
      const to = join(folderWith({}), "not", "there yet");
      const preview = await previewHome(from, to);
      const id = idOf(preview, one);
      expect(await copyItems(preview, [id], to)).toEqual([{ id, result: "copied" }]);
      expect(statSync(to).mode & 0o777).toBe(0o700);
    }
  });

  it("has only what was named, for the person alone, and nothing changes at the source", async () => {
    const [from, to] = [home(), folderWith({})];
    const before = contents(from);
    const preview = await previewHome(from, to);
    const ids = ["instructions:claude", "skill:claude:fix", "server:claude"].map((one) =>
      idOf(preview, one),
    );
    expect(await copyItems(preview, [...ids, ...ids], to)).toEqual(
      ids.map((id) => ({ id, result: "copied" })),
    );
    expect(files(to)).toEqual([
      "config/mcp.json",
      "instructions/claude.md",
      "skills/fix/SKILL.md",
      "skills/fix/scripts/run.sh",
    ]);
    expect(JSON.parse(readFileSync(join(to, "config/mcp.json"), "utf8"))).toEqual({
      mcpServers: { files: { command: "node", args: ["x.js"], env: { MODE: "a" } } },
    });
    const rights = (name: string) => (statSync(join(to, name)).mode & 0o777).toString(8);
    expect(["config", "skills/fix/scripts"].map(rights)).toEqual(["700", "700"]);
    expect(
      ["config/mcp.json", "skills/fix/SKILL.md", "skills/fix/scripts/run.sh"].map(rights),
    ).toEqual(["600", "600", "700"]);
    expect(JSON.stringify(contents(to))).not.toContain(RANDOM);
    expect(contents(from)).toEqual(before);
    // The next look knows them.
    const again = await previewHome(from, to);
    const states = Object.fromEntries(again.items.map(({ id, state }) => [id, state]));
    expect(ids.map((id) => states[id])).toEqual(["same", "same", "same"]);
    expect((await copyItems(again, ids, to)).map(({ result }) => result)).toEqual([
      "already there",
      "already there",
      "already there",
    ]);
  });

  it("does not write over something else unless the person says so", async () => {
    const [from, to] = [
      home(),
      folderWith({ "skills/fix/SKILL.md": "mine", "skills/fix/own.md": "mine" }),
    ];
    writeFileSync(join(to, "skills/fix/own.md"), "mine");
    mkdirSync(join(to, "config"));
    writeFileSync(
      join(to, "config/mcp.json"),
      '{"mcpServers":{"files":{"command":"mine"},"b":{"command":"b"}}}',
    );
    const preview = await previewHome(from, to);
    const ids = ["skill:claude:fix", "server:claude"].map((one) => idOf(preview, one));
    const refused = await copyItems(preview, ids, to);
    expect(refused.map(({ result, why }) => [result, why])).toEqual([
      ["refused", "skills/fix has another content already"],
      ["refused", "config/mcp.json has another content already"],
    ]);
    expect(readFileSync(join(to, "skills/fix/SKILL.md"), "utf8")).toBe("mine");
    expect(
      (await copyItems(preview, ids, to, { replaces: true })).map(({ result }) => result),
    ).toEqual(["copied", "copied"]);
    expect(files(join(to, "skills"))).toEqual(["fix/SKILL.md", "fix/scripts/run.sh"]);
    const { mcpServers } = JSON.parse(readFileSync(join(to, "config/mcp.json"), "utf8"));
    expect([mcpServers.files.command, mcpServers.b.command]).toEqual(["node", "b"]);
  });

  it("is refused for what was not shown: another content has another ID", async () => {
    const [from, to] = [home(), folderWith({})];
    const id = idOf(await previewHome(from, to), "command:codex");
    writeFileSync(join(from, ".codex/prompts/undo.md"), "Something else.\n");
    const [done] = await copyItems(await previewHome(from, to), [id], to);
    expect([done?.result, files(to)]).toEqual(["refused", []]);
  });

  it("finds a Greek name in either form of the accents", async () => {
    const from = folderWith({ [".codex/prompts/αναίρεση.md".normalize("NFD")]: "Άλλο.\n" });
    const to = folderWith({});
    const id = idOf(await previewHome(from, to), "command:codex");
    for (const [form, result] of [
      ["NFC", "copied"],
      ["NFD", "already there"],
    ] as const) {
      const done = await copyItems(await previewHome(from, to), [id.normalize(form)], to);
      expect(done).toMatchObject([{ id, result }]);
    }
    expect(files(to)).toHaveLength(1);
  });

  it("does not go through a link in the app home, and a broken file of ours keeps nothing else out", async () => {
    const [from, to, other] = [home(), folderWith({ "config/mcp.json": "{" }), folderWith({})];
    symlinkSync(other, join(to, "commands"));
    const preview = await previewHome(from, to);
    expect(preview.notes.map(({ path }) => path)).toContain("config/mcp.json");
    const ids = ["command:codex", "server:claude", "skill:claude:plan"].map((one) =>
      idOf(preview, one),
    );
    const done = await copyItems(preview, ids, to);
    expect(done.map(({ result }) => result)).toEqual(["refused", "refused", "copied"]);
    expect([files(other), readFileSync(join(to, "config/mcp.json"), "utf8")]).toEqual([[], "{"]);
    expect(existsSync(join(to, "skills/plan/SKILL.md"))).toBe(true);
  });
});
