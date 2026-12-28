/**
 * What the files of a project say about it, for `init` (extras 3): only what a file shows, each with its file. The files are text of
 * strangers: a name with a sign that nobody sees, or one that could end its line, is left out, and no file is read through a link.
 */
import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { byForm } from "@harness/tools";
import { realAt } from "../look-at.ts";
import { everySignInALine } from "../show/signs.ts";
import { testsOf } from "./checks.ts";

const MOST_BYTES = 512 * 1024;
const MOST_NAMES = 12;
const MOST_SIGNS = 120;

export interface Fact {
  /** A text that knows one of these tells an agent this already. */
  readonly words: readonly string[];
  readonly line: string;
}

export interface Part {
  readonly title: string;
  readonly facts: readonly Fact[];
}

/** A lock file names the program that installs the packages, and nobody else writes that file. */
const INSTALLERS: readonly (readonly [file: string, program: string])[] = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["package-lock.json", "npm"],
  ["uv.lock", "uv"],
  ["poetry.lock", "poetry"],
  ["Gemfile.lock", "bundler"],
];

const ELSEWHERE = [
  "CONTRIBUTING.md",
  "docs/CONTRIBUTING.md",
  ".github/CONTRIBUTING.md",
  "ARCHITECTURE.md",
  "docs/ARCHITECTURE.md",
  "STYLE.md",
  ".github/copilot-instructions.md",
  ".cursorrules",
];

const FORMS = [
  ".editorconfig",
  "biome.json",
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.ts",
  ".prettierrc",
  "ruff.toml",
  "mypy.ini",
  "rustfmt.toml",
  "clippy.toml",
  ".golangci.yml",
  ".pre-commit-config.yaml",
];

/** Scripts that a person starts by hand come first, and a package manager starts the others by itself. */
const USUAL = /^(?:build|test|lint|format|check|type|dev|start|e2e)/;
const BY_ITSELF = /^(?:pre|post)(?:install|pack|publish|version|test|build)$|^prepare$|^install$/;

export async function factsOf(root: string): Promise<readonly Part[]> {
  const files = new Files(root);
  const manifest = await manifestOf(files);
  const runner = await runnerOf(files);
  const commands = await commandFacts(files, manifest, runner);
  const said = commands.map(({ line }) => line).join("\n");
  const checks = (await workflowFacts(files)).filter(
    ({ words }) => !words.some((word) => said.includes(code(word))),
  );
  const parts = [
    { title: "The project", facts: await projectFacts(files, manifest) },
    { title: "Commands", facts: commands },
    { title: "What the checks of the repository run", facts: checks },
    { title: "Written elsewhere", facts: await elsewhereFacts(files) },
  ];
  return parts.filter(({ facts }) => facts.length > 0);
}

class Files {
  readonly #root: string;

  constructor(root: string) {
    this.#root = root;
  }

  get root(): string {
    return this.#root;
  }

  /** Its text, or null for what is no plain file of this project or is too long for one that a person writes. */
  async text(name: string): Promise<string | null> {
    if (!(await this.has(name))) return null;
    try {
      const file = await open(
        join(this.#root, name),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const about = await file.stat();
        if (!about.isFile() || about.size > MOST_BYTES) return null;
        return await file.readFile("utf8");
      } finally {
        await file.close();
      }
    } catch {
      // intentionally ignored: a file that cannot be read says nothing, and nothing is said about it
      return null;
    }
  }

  /** It stands in this project itself, and no link on the way leads out of it. */
  async has(name: string): Promise<boolean> {
    const place = join(this.#root, name);
    return (await realAt(place)) === place;
  }

  async those(names: readonly string[]): Promise<string[]> {
    const found: string[] = [];
    for (const name of names) if ((await this.text(name)) !== null) found.push(name);
    return found;
  }

  async within(folder: string): Promise<string[]> {
    if (!(await this.has(folder))) return [];
    // intentionally ignored: a folder that cannot be listed says nothing
    const names = await readdir(join(this.#root, folder)).catch(() => []);
    return names.sort().map((name) => `${folder}/${name}`);
  }
}

/** Can it stand in one line between two backticks, exactly as it is, and be read there? */
const isPlain = (word: string): boolean =>
  word.trim() === word &&
  word !== "" &&
  word.length <= MOST_SIGNS &&
  !word.includes("`") &&
  everySignInALine(word) === word &&
  byForm(word) === word;

const code = (word: string): string => `\`${word}\``;
const listed = (words: readonly string[]): string => words.map(code).join(", ");
const from = (text: string, file: string, ...words: readonly string[]): Fact => ({
  words,
  line: `${text} (${code(file)})`,
});

interface Manifest {
  readonly scripts: readonly string[];
  readonly workspaces: readonly string[];
  readonly node: string | null;
}

async function manifestOf(files: Files): Promise<Manifest | null> {
  const text = await files.text("package.json");
  if (text === null) return null;
  let said: unknown;
  try {
    said = JSON.parse(text);
  } catch {
    // intentionally ignored: a broken manifest says nothing
    return null;
  }
  const { scripts, workspaces, engines } = recordOf(said);
  const node = recordOf(engines).node;
  const parts = Array.isArray(workspaces) ? workspaces : recordOf(workspaces).packages;
  return {
    scripts: Object.keys(recordOf(scripts)).filter(isPlain),
    workspaces: wordsOf(parts),
    node: typeof node === "string" && isPlain(node) ? node : null,
  };
}

const recordOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const wordsOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((one): one is string => typeof one === "string" && isPlain(one))
    : [];

async function runnerOf(files: Files): Promise<string> {
  for (const [file, program] of INSTALLERS.slice(0, 3)) if (await files.has(file)) return program;
  return "npm";
}

async function projectFacts(files: Files, manifest: Manifest | null): Promise<Fact[]> {
  const facts: Fact[] = [];
  const first = async (file: string, form: RegExp): Promise<string | null> => {
    const word = (await files.text(file))?.match(form)?.[1]?.trim();
    return word !== undefined && isPlain(word) ? word : null;
  };
  const kinds = [
    ["TypeScript", "tsconfig.json"],
    ["Rust", "Cargo.toml"],
    ["Swift", "Package.swift"],
    ["Java", "pom.xml"],
    ["Ruby", "Gemfile"],
    ["PHP", "composer.json"],
  ] as const;
  for (const [name, file] of kinds)
    if ((await files.text(file)) !== null) facts.push(from(name, file, file, name));
  const versions = [
    ["Node", ".node-version", /^(\S+)\s*$/],
    ["Node", ".nvmrc", /^(\S+)\s*$/],
    ["Rust", "rust-toolchain.toml", /^\s*channel\s*=\s*"([^"\n]+)"/m],
    ["Go", "go.mod", /^go\s+(\S+)/m],
    ["Python", ".python-version", /^(\S+)\s*$/],
    ["Python", "pyproject.toml", /^\s*requires-python\s*=\s*"([^"\n]+)"/m],
  ] as const;
  for (const [name, file, form] of versions) {
    const version = await first(file, form);
    if (version !== null) facts.push(from(`${name} ${code(version)}`, file, file));
  }
  if (manifest?.node != null)
    facts.push(from(`Node ${code(manifest.node)}`, "package.json", `Node ${code(manifest.node)}`));
  for (const [file, program] of INSTALLERS)
    if (await files.has(file))
      facts.push({
        words: [file],
        line: `${program} installs the packages, and only it writes ${code(file)}`,
      });
  facts.push(...(await workspaceFacts(files, manifest)));
  return facts;
}

async function workspaceFacts(files: Files, manifest: Manifest | null): Promise<Fact[]> {
  const pnpm = (await files.text("pnpm-workspace.yaml"))?.match(
    /^packages:[ \t]*\n((?:[ \t]*(?:-.*|#.*)?\n?)*)/m,
  )?.[1];
  const cargo = (await files.text("Cargo.toml"))?.match(
    /^\[workspace\][^[]*?^members\s*=\s*\[([^\]]*)\]/ms,
  )?.[1];
  const found = [
    [
      "pnpm-workspace.yaml",
      [...(pnpm ?? "").matchAll(/^[ \t]*-[ \t]+["']?([^"'\n]+?)["']?[ \t]*$/gm)].map(
        ([, one = ""]) => one,
      ),
    ],
    ["package.json", manifest?.workspaces ?? []],
    ["Cargo.toml", [...(cargo ?? "").matchAll(/"([^"\n]+)"/g)].map(([, one = ""]) => one)],
  ] as const;
  return found.flatMap(([file, names]) => {
    const parts = names.filter((name) => isPlain(name) && !name.startsWith("!"));
    if (parts.length === 0) return [];
    return [from(`Parts: ${listed(parts.slice(0, MOST_NAMES))}`, file, file)];
  });
}

async function commandFacts(
  files: Files,
  manifest: Manifest | null,
  runner: string,
): Promise<Fact[]> {
  const facts: Fact[] = [];
  const tests = await testsOf(files.root);
  if (tests !== null && (await files.text(tests.file)) !== null)
    facts.push(
      from(
        `${code(tests.command)}: a task that changes something is measured with it at its end`,
        tests.file,
        tests.command,
      ),
    );
  const scripts = (manifest?.scripts ?? []).filter(
    (name) => !BY_ITSELF.test(name) && !(name === "test" && tests?.file === "package.json"),
  );
  const inOrder = [
    ...scripts.filter((name) => USUAL.test(name)),
    ...scripts.filter((name) => !USUAL.test(name)),
  ];
  for (const name of inOrder.slice(0, MOST_NAMES))
    facts.push(from(code(`${runner} run ${name}`), "package.json", `run ${name}`));
  const makefile = (await files.text("Makefile")) ?? "";
  const targets = [...makefile.matchAll(/^([A-Za-z0-9][\w-]*)[ \t]*:(?!=)/gm)].map(
    ([, name = ""]) => name,
  );
  for (const name of [...new Set(targets)].filter(isPlain).slice(0, MOST_NAMES))
    if (tests?.command !== `make ${name}`)
      facts.push(from(code(`make ${name}`), "Makefile", `make ${name}`));
  const python = (await files.text("pyproject.toml")) ?? "";
  const tools = ["ruff", "black", "mypy", "pyright"].filter((name) =>
    new RegExp(`^\\[tool\\.${name}[.\\]]`, "m").test(python),
  );
  if (tools.length > 0) {
    const names = tools.map(code).join(" and ");
    facts.push({
      words: tools,
      line: `${names} ${tools.length === 1 ? "has its" : "have their"} settings in \`pyproject.toml\``,
    });
  }
  return facts;
}

/** Commands of GitHub's workflows. One that needs a value of their server, sets that server up, or is a part of a longer one says nothing here. */
async function workflowFacts(files: Files): Promise<Fact[]> {
  const facts = new Map<string, Fact>();
  for (const file of await files.within(".github/workflows")) {
    if (!/\.ya?ml$/.test(file) || !isPlain(file)) continue;
    for (const command of commandsOf((await files.text(file)) ?? ""))
      if (!facts.has(command)) facts.set(command, from(code(command), file, command));
  }
  return [...facts.values()].slice(0, MOST_NAMES);
}

const TELLS_NOTHING =
  /\$[{A-Z]|\bsudo\b|^(?:#|echo\b|if\b|then\b|else\b|fi\b|for\b|do\b|done\b|set\b|cd\b|\})/;

function commandsOf(workflow: string): string[] {
  const lines = workflow.split(/\r?\n/);
  const found: string[] = [];
  for (let at = 0; at < lines.length; at += 1) {
    const step = /^([ \t]*(?:-[ \t]+)?)run:[ \t]*(.*)$/.exec(lines[at] ?? "");
    if (step === null) continue;
    const [, before = "", rest = ""] = step;
    if (!/^[|>]/.test(rest)) {
      found.push(rest.replace(/^(["'])(.*)\1$/, "$2").trim());
      continue;
    }
    let isPart = false;
    while (at + 1 < lines.length) {
      const next = lines[at + 1] ?? "";
      if (next.trim() !== "" && next.search(/\S/) <= before.length) break;
      at += 1;
      const goesOn = next.trimEnd().endsWith("\\");
      // With `>` the lines are one command.
      if (rest.startsWith("|") && !isPart && !goesOn) found.push(next.trim());
      isPart = goesOn;
    }
  }
  return found.filter((command) => isPlain(command) && !TELLS_NOTHING.test(command));
}

async function elsewhereFacts(files: Files): Promise<Fact[]> {
  const facts = (await files.those(ELSEWHERE)).map((file) => ({
    words: [file],
    line: code(file),
  }));
  const forms = await files.those(FORMS);
  if (forms.length > 0)
    facts.push({ words: forms, line: `The form of the code: ${listed(forms)}` });
  return facts;
}
