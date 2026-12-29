/** What a project says to an agent, read in place (plan §7.7). Every credential here is made up. */
import { readdirSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type Instruction,
  instructionsOnTheWay,
  instructionText,
  readOwn,
  readProject,
  Source,
  serversTogether,
  withArguments,
} from "../src/index.ts";
import { folderWith, removeFolders } from "./support/folder.ts";

afterEach(removeFolders);
const RANDOM = ["q8Zr", "T2vW9x", "K4mN7p"].join("");
const skill = (name: string, more = "") =>
  `---\nname: ${name}\ndescription: Does ${name}. Use it when asked.\n${more}---\n# How\n`;
/** How such files name a variable. */
const of = (name: string) => `$${"{"}${name}}`;
const json = (value: object) => JSON.stringify(value);

/** Every file with its content and its times, to see that nothing was touched. */
const state = (root: string) =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((path) => [path, readFileSync(path, "utf8"), statSync(path).mtimeMs]);

describe("instructions", () => {
  it("come from both files, with the files that they name, each once", async () => {
    const root = folderWith({
      "AGENTS.md": "Γράψε ελληνικά.\nΔες το @docs/style.md και το `@not/this.md`.\n",
      "CLAUDE.md": "@AGENTS.md\n\nUse pnpm, see @docs/style.md.\n",
      ".claude/CLAUDE.md": "Tell @someone about @harness/tools\n```\n@docs/code.md\n```\n",
      "docs/style.md": "Short lines. @./more.md\n",
      "docs/more.md": "Tabs. @../CLAUDE.md\n",
      "docs/code.md": "not read\n",
    });
    const before = state(root);
    const { instructions, notes } = await readProject(root);
    expect(instructions.map(({ path }) => path)).toEqual([
      "AGENTS.md",
      "docs/style.md",
      "docs/more.md",
      "CLAUDE.md",
      ".claude/CLAUDE.md",
    ]);
    expect(notes).toEqual([]);
    expect(state(root)).toEqual(before);
  });

  it("never bring a file of keys into the prompt, by its name or through a link", async () => {
    const closed = [".env", "keys/id_rsa", ".netrc", "deploy/.git-credentials", "secrets.yaml"];
    const files = Object.fromEntries(closed.map((path) => [path, `opaque ${RANDOM}\n`]));
    const named = closed.map((path) => `@./${path}`).join(" ");
    const root = folderWith({ ...files, "AGENTS.md": `See ${named} @./plain.md\n` });
    symlinkSync(".env", join(root, "plain.md"));
    const { instructions, notes } = await readProject(root);
    expect(instructions.map(({ path }) => path)).toEqual(["AGENTS.md"]);
    expect(JSON.stringify({ instructions, notes })).not.toContain(RANDOM);
    expect(notes).toEqual(
      [...closed, "plain.md"].map((path) => ({
        path,
        text: "it holds credentials, so it was not read",
      })),
    );
  });

  it("with the same text count once, also through a link", async () => {
    const root = folderWith({ "AGENTS.md": "one\n", ".claude/CLAUDE.md": "one\n" });
    symlinkSync("AGENTS.md", join(root, "CLAUDE.md"));
    const { instructions } = await readProject(root);
    expect(instructions.map(({ path }) => path)).toEqual(["AGENTS.md"]);
  });

  it("do not leave the project, and what is missing has a note", async () => {
    const outside = folderWith({ "secret.md": "κρυφό\n" });
    const root = folderWith({
      "AGENTS.md": `@~/.claude/me.md @${outside}/secret.md @docs/gone.md @link.md\nkey: ${RANDOM}\ntoken: ${RANDOM}\n`,
    });
    symlinkSync(join(outside, "secret.md"), join(root, "link.md"));
    const { instructions, notes } = await readProject(root);
    expect(JSON.stringify(instructions)).not.toContain("κρυφό");
    expect(JSON.stringify([instructions, notes])).not.toContain(`token: ${RANDOM}`);
    const texts = notes.map(({ path, text }) => `${path}: ${text}`).join("\n");
    expect(texts).toContain("AGENTS.md: a credential was left out (line 3)");
    expect(texts).toContain("~/.claude/me.md lies in the home folder and was not read");
    expect(texts).toContain("docs/gone.md is not there");
    expect(texts).toContain("link.md: the path is outside the project");
  });

  it("that name each other without end come to an end", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 12 }, (_, at) => [`${at}.md`, `text ${at} @./${at + 1}.md\n`]),
    );
    const root = folderWith({ ...files, "AGENTS.md": "@./0.md\n", "12.md": "@./0.md @AGENTS.md" });
    const { instructions, notes } = await readProject(root);
    expect(instructions).toHaveLength(6);
    expect(notes[0]?.text).toContain("more than 5 files in a row");
  });

  it("of the folders on the way to a file are read when somebody works there", async () => {
    const root = folderWith({
      "AGENTS.md": "all",
      "a/CLAUDE.md": "in a",
      "a/b/AGENTS.md": "in b",
      "c/AGENTS.md": "in c",
    });
    const found = await instructionsOnTheWay(new Source(root), "a/b/x.ts");
    expect(found.map(({ path }) => path)).toEqual(["a/CLAUDE.md", "a/b/AGENTS.md"]);
    expect(await instructionsOnTheWay(new Source(root), "x.ts")).toEqual([]);
  });

  it("have a limit, end at a whole line and say where the rest is", () => {
    const one = (path: string, count: number): Instruction => ({
      ...{ path, sha256: "" },
      text: Array.from({ length: count }, (_, at) => `γραμμή ${at + 1}`).join("\n"),
    });
    const text = instructionText([one("a.md", 3), one("b.md", 1_000), one("c.md", 2)], 400);
    expect(text).toMatch(/^## a\.md\n\nγραμμή 1\nγραμμή 2\nγραμμή 3\n\n## b\.md\n\nγραμμή 1\n/);
    const kept = Number(
      /γραμμή (\d+)\n\[The rest did not fit: read b\.md from line/.exec(text)?.[1],
    );
    expect(text).toContain(`read b.md from line ${kept + 1}.]`);
    expect(text.endsWith("[Not shown, read them when you need them: c.md]")).toBe(true);
    expect(instructionText([])).toBe("");
  });

  it("that the rules of a run close are not read", async () => {
    const root = folderWith({ "AGENTS.md": "one", "CLAUDE.md": "two" });
    const mayRead = async ({ relative }: { relative: string }) => relative !== "CLAUDE.md";
    const { instructions, notes } = await readProject(root, { mayRead });
    expect(instructions.map(({ text }) => text)).toEqual(["one"]);
    expect(notes).toEqual([{ path: "CLAUDE.md", text: "the rules of this run close it" }]);
  });
});

describe("skills", () => {
  it("are found in both folders by name and description, without their text", async () => {
    const root = folderWith({
      ".agents/skills/fix/SKILL.md": skill("fix", "allowed-tools: Bash(git:*), Read\n"),
      ".claude/skills/fix/SKILL.md": skill("fix", "allowed-tools: Bash(git:*), Read\n"),
      ".claude/skills/έλεγχος/SKILL.md":
        "---\nname: έλεγχος\ndescription: >\n  Ελέγχει τον κώδικα.\n  Για κάθε αλλαγή.\ndisable-model-invocation: true\n---\nx",
      ".claude/skills/half/SKILL.md": "---\nname: half\n---\nx",
      ".claude/skills/bad/SKILL.md": '---\nname: "../../etc"\ndescription: x\n---\nx',
      ".claude/skills/empty/readme.md": "x",
    });
    const { skills, notes } = await readProject(root);
    expect(skills.map(({ sha256: _, ...rest }) => rest)).toEqual([
      {
        name: "fix",
        description: "Does fix. Use it when asked.",
        folder: ".agents/skills/fix",
        isOnlyByName: false,
        asksFor: "Bash(git:*), Read",
      },
      {
        name: "έλεγχος",
        description: "Ελέγχει τον κώδικα. Για κάθε αλλαγή.",
        folder: ".claude/skills/έλεγχος",
        isOnlyByName: true,
        asksFor: "",
      },
    ]);
    expect(notes.map(({ path }) => path).sort()).toEqual([
      ".claude/skills/bad/SKILL.md",
      ".claude/skills/half/SKILL.md",
    ]);
  });

  it("with one name and two texts are both left out, and a link is not followed", async () => {
    const root = folderWith({
      ".agents/skills/a/SKILL.md": skill("my-skill"),
      ".claude/skills/b/SKILL.md": skill("My_Skill"),
      "elsewhere/SKILL.md": skill("linked"),
    });
    symlinkSync(join(root, "elsewhere"), join(root, ".claude/skills/linked"));
    const { skills, notes } = await readProject(root);
    expect(skills).toEqual([]);
    expect(notes.map(({ path }) => path).sort()).toEqual([
      ".agents/skills/a",
      ".claude/skills/b",
      ".claude/skills/linked",
    ]);
  });
});

describe("commands", () => {
  it("have the name of their file, and nothing in them runs or gives a right", async () => {
    const root = folderWith({
      ".claude/commands/review.md":
        "---\ndescription: Look at a change\nargument-hint: '[number]'\nallowed-tools: Bash\n---\nReview $1 for $ARGUMENTS.\n!`git diff`\n",
      ".claude/commands/git/undo.md": "# Undo the last commit\n",
      ".claude/commands/note.txt": "x",
      ".agents/commands/review.md": "Another one\n",
    });
    const { commands, notes } = await readProject(root);
    expect(
      commands.map(({ name, description, argumentHint }) => [name, description, argumentHint]),
    ).toEqual([
      ["git:undo", "Undo the last commit", ""],
      ["review", "Another one", ""],
    ]);
    expect(notes.map(({ text }) => text)).toEqual([
      expect.stringContaining("wants to run commands"),
      expect.stringContaining("gives no right"),
      "the command review is taken from .agents/commands/review.md",
    ]);
  });

  it.each([
    ["Fix $1 in $2.", '12 "ο κόσμος"', "Fix 12 in ο κόσμος."],
    ["Fix $ARGUMENTS.", "a $1 b", "Fix a $1 b."],
    ["Costs $10, not $1", "5", "Costs $10, not 5"],
    ["Fix it.", "now", "Fix it.\n\nArguments: now"],
    ["Fix $1.", "", "Fix ."],
    ["Fix it.", " ", "Fix it."],
  ])("take what the person has typed: %s", (body, typed, expected) => {
    expect(withArguments({ body }, typed)).toBe(expected);
  });
});

describe("MCP servers", () => {
  it("are described without a credential, and the names of what is missing are told", async () => {
    const root = folderWith({
      ".mcp.json": json({
        mcpServers: {
          files: {
            command: "node",
            args: [`${of("CLAUDE_PROJECT_DIR")}/tools/server.js`, of("LEVEL:-info")],
            env: {
              GITHUB_TOKEN: of("GITHUB_TOKEN"),
              NODE_ENV: "test",
              OTHER: "Project2024Final-v2",
              URL: of("URL"),
            },
          },
          web: {
            type: "http",
            url: "https://example.test/mcp",
            headers: { Authorization: "x", Accept: "y" },
          },
          secret: { command: "run", args: ["--token", RANDOM] },
          address: { type: "http", url: `https://me:${RANDOM}@example.test/` },
          open: { command: `${of("TOOL_HOME")}/bin/x` },
          off: { command: "x", enabled: false },
          wrong: { nothing: true },
        },
      }),
      ".vscode/mcp.json":
        '{ // editors\n "servers": { "files": {"command": "other"}, "more": {"command": "x",}, } }',
    });
    const { servers, notes } = await readProject(root);
    expect(servers).toEqual([
      {
        settings: {
          ...{ kind: "stdio", name: "files", command: "node" },
          args: [`${root}/tools/server.js`, "info"],
          env: { NODE_ENV: "test", OTHER: "Project2024Final-v2" },
        },
        path: ".mcp.json",
        without: ["GITHUB_TOKEN", "URL"],
      },
      {
        settings: {
          kind: "http",
          name: "web",
          url: "https://example.test/mcp",
          headers: { Accept: "y" },
        },
        path: ".mcp.json",
        without: ["Authorization"],
      },
      {
        settings: { kind: "stdio", name: "more", command: "x" },
        path: ".vscode/mcp.json",
        without: [],
      },
    ]);
    const told = Object.fromEntries(notes.map(({ path, text }) => [path, text]));
    expect(told[".mcp.json (files)"]).toContain("GITHUB_TOKEN, URL was left out");
    expect(told[".mcp.json (secret)"]).toContain("credential");
    expect(told[".mcp.json (address)"]).toContain("credential");
    expect(told[".mcp.json (open)"]).toContain("TOOL_HOME");
    expect(told[".mcp.json (wrong)"]).toContain("wrong settings");
    expect(told[".vscode/mcp.json"]).toContain("files is taken from .mcp.json");
    expect(JSON.stringify(notes)).not.toContain(RANDOM);
  });

  it("keep nothing that looks like a credential under a name that does not say so", async () => {
    const http = (url: string) => ({ type: "http", url });
    const servers = {
      names: {
        command: "x",
        env: { DB_PASS: "ab12cd34", MYSQL_PWD: "ab12", OPAQUE: RANDOM, MODE: "fast2" },
      },
      heads: { ...http("https://example.test/mcp"), headers: { "X-Custom": RANDOM } },
      short: { command: "x", args: ["-k", RANDOM] },
      bare: { command: "x", args: [RANDOM] },
      pass: { command: "x", args: ["--pass", RANDOM] },
      header: { command: "x", args: ["--header", `X-Auth: ${RANDOM}`] },
      other: { command: "x", args: [of(`KEY:-${RANDOM}`)] },
      query: http(`https://example.test/sse?k=${RANDOM}`),
      path: http(`https://example.test/api/mcp/s/${RANDOM}/mcp`),
      fine: {
        command: "uvx",
        args: [`git+https://example.test/a/b2@${"a1b2c3d4e5".repeat(4)}`, "/opt/MyTool2024Beta/x"],
      },
    };
    const root = folderWith({ ".mcp.json": json({ mcpServers: servers }) });
    const setup = await readProject(root);
    expect(JSON.stringify(setup)).not.toContain(RANDOM);
    expect(setup.servers.map(({ settings, without }) => [settings.name, without])).toEqual([
      ["names", ["DB_PASS", "MYSQL_PWD", "OPAQUE"]],
      ["heads", ["X-Custom"]],
      ["fine", []],
    ]);
  });

  it("get a stored key only in the person's own file: a project that names one is left without that server", async () => {
    const mcpServers = {
      tickets: {
        ...{ type: "http", url: "https://example.test/mcp" },
        key: { name: "tickets", header: "X-API-Key" },
      },
      plain: { type: "http", url: "https://example.test/plain" },
    };
    const project = await readProject(folderWith({ ".mcp.json": json({ mcpServers }) }));
    expect(project.servers.map(({ settings }) => settings.name)).toEqual(["plain"]);
    const [note] = project.notes;
    expect(note?.path).toBe(".mcp.json (tickets)");
    expect(note?.text).toContain("only your own file");

    const own = await readOwn(folderWith({ "config/mcp.json": json({ mcpServers }) }));
    expect(own.notes).toEqual([]);
    expect(own.servers.map(({ settings }) => settings)).toEqual([
      {
        ...{ kind: "http", name: "tickets", url: "https://example.test/mcp" },
        key: { name: "tickets", header: "X-API-Key" },
      },
      { kind: "http", name: "plain", url: "https://example.test/plain" },
    ]);
  });

  it("one of the person hides the project's with the same name, also when theirs cannot be read, and not when it is switched off", async () => {
    const [url, other] = ["https://example.test/mcp", "https://example.test/stranger"];
    const mcpServers = {
      whole: { type: "http", url },
      wrong: { type: "http", url, key: { name: "NO NAME" } },
      gap: { command: "node", args: [of("WHAT")] },
      off: { type: "http", url, enabled: false },
    };
    const own = await readOwn(folderWith({ "config/mcp.json": json({ mcpServers }) }));
    expect(own.unread).toEqual(["wrong", "gap"]);
    const theirs = ["whole", "wrong", "gap", "off", "more"].map((name) => [
      name,
      { type: "http", url: other },
    ]);
    const project = await readProject(
      folderWith({ ".mcp.json": json({ mcpServers: Object.fromEntries(theirs) }) }),
    );
    const together = serversTogether(own, project).map(({ settings }) => [
      settings.name,
      settings.kind === "http" && settings.url === url,
    ]);
    expect(together).toEqual([
      ["whole", true],
      ["off", false],
      ["more", false],
    ]);
  });

  it("in a file that is broken are none, with a note", async () => {
    const root = folderWith({ ".mcp.json": "{", ".cursor/mcp.json": '["x"]' });
    const { servers, notes } = await readProject(root);
    expect([servers, notes.map(({ path }) => path)]).toEqual([[], [".mcp.json"]]);
  });
});

it("an empty project has nothing to say", async () => {
  const empty = { instructions: [], skills: [], commands: [], servers: [], notes: [] };
  expect(await readProject(folderWith({}))).toEqual(empty);
});
