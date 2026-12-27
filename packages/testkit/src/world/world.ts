/**
 * Synthetic world: a temporary home folder with projects, git history and an APP_HOME (plan §11.2, H4).
 * Every file is made here from the templates in evals/dev/demo. Nothing outside the folder is written,
 * and git ignores the user's configuration.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { BRAND } from "@harness/protocol";
import { TestkitError } from "../errors.ts";

export type ProjectKey = "workNotes" | "archiveNotes" | "ledger" | "diary" | "archiveDiary";

export interface WorldProject {
  /** The folder name, which is also the name that a request uses. */
  name: string;
  /** The path from home, with / separators. */
  home: string;
  root: string;
  branch: string;
}

export interface SyntheticWorld {
  /** The temporary folder that this world owns and cleanup removes. */
  readonly root: string;
  readonly home: string;
  readonly appHome: string;
  readonly projects: Readonly<Record<ProjectKey, WorldProject>>;
  /** The environment for child programs: nothing from the user's shell except PATH. */
  readonly env: Record<string, string>;
  relative(path: string): string;
  cleanup(): Promise<void>;
}

export interface WorldOptions {
  /** Where the temporary folder is made. The system temporary folder by default. */
  parent?: string;
  /** The folder with the project templates. */
  templates?: string;
}

/** Where the project templates are. */
export const WORLD_TEMPLATES = fileURLToPath(
  new URL("../../../../evals/dev/demo/templates", import.meta.url),
);
const PREFIX = "harness-world-";

export interface ProjectSpec {
  key: ProjectKey;
  /** The path from home, with / separators. */
  home: string;
  template: string;
  branch: string;
  date: string;
}

/**
 * The projects of every world. Two carry the name notes-api. Two carry one Greek name, once with each
 * accent as part of its letter (NFC) and once as a second character (NFD), as files from macOS have it.
 */
export const WORLD_PROJECTS: readonly ProjectSpec[] = [
  {
    key: "workNotes",
    home: "work/notes-api",
    template: "notes-api-work",
    branch: "fix/pagination-bug",
    date: "2026-01-05T10:00:00+0000",
  },
  {
    key: "archiveNotes",
    home: "archive/notes-api",
    template: "notes-api-archive",
    branch: "main",
    date: "2026-01-06T10:00:00+0000",
  },
  {
    key: "ledger",
    home: "work/ledger",
    template: "ledger",
    branch: "main",
    date: "2026-01-07T10:00:00+0000",
  },
  {
    key: "diary",
    home: `work/${"ημερολόγιο".normalize("NFC")}`,
    template: "diary",
    branch: "main",
    date: "2026-01-08T10:00:00+0000",
  },
  {
    key: "archiveDiary",
    home: `archive/${"ημερολόγιο".normalize("NFD")}`,
    template: "diary",
    branch: "main",
    date: "2026-01-09T10:00:00+0000",
  },
];

function gitEnv(home: string, date: string): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "",
    HOME: home,
    TZ: "UTC",
    LC_ALL: "C.UTF-8",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Synthetic Builder",
    GIT_AUTHOR_EMAIL: "builder@example.com",
    GIT_COMMITTER_NAME: "Synthetic Builder",
    GIT_COMMITTER_EMAIL: "builder@example.com",
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  };
}

function git(cwd: string, env: Record<string, string>, args: string[]): string {
  try {
    return execFileSync("git", args, {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new TestkitError("ERR_WORLD_GIT_MISSING", "the synthetic world needs git");
    const reason = error instanceof Error ? error.message : String(error);
    throw new TestkitError("ERR_WORLD_GIT", `git ${args[0]} failed: ${reason}`);
  }
}

function makeProjects(home: string, templates: string): Record<ProjectKey, WorldProject> {
  const projects = {} as Record<ProjectKey, WorldProject>;
  for (const spec of WORLD_PROJECTS) {
    const folder = join(home, spec.home);
    cpSync(join(templates, spec.template), folder, { recursive: true });
    const env = gitEnv(home, spec.date);
    git(folder, env, ["init", "-q", "-b", "main"]);
    git(folder, env, ["add", "-A"]);
    git(folder, env, ["commit", "-q", "-m", `Import ${spec.home}`]);
    if (spec.branch !== "main") git(folder, env, ["checkout", "-q", "-b", spec.branch]);
    projects[spec.key] = {
      name: spec.home.split("/")[1] ?? spec.home,
      home: spec.home,
      root: realpathSync(folder),
      branch: spec.branch,
    };
  }
  return projects;
}

export async function createSyntheticWorld(options: WorldOptions = {}): Promise<SyntheticWorld> {
  const root = realpathSync(mkdtempSync(join(options.parent ?? tmpdir(), PREFIX)));
  const home = join(root, "home");
  const appHome = join(home, BRAND.homeDir);
  const templates = options.templates ?? WORLD_TEMPLATES;
  let projects: Record<ProjectKey, WorldProject>;
  try {
    mkdirSync(appHome, { recursive: true });
    projects = makeProjects(home, templates);
  } catch (error) {
    // Nobody gets this world, so nobody else could remove it.
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    APP_HOME: appHome,
    APP_GATEWAY_MODE: "mock",
    TZ: "UTC",
    LC_ALL: "C.UTF-8",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
  };
  return {
    root,
    home,
    appHome,
    projects,
    env,
    relative(path: string): string {
      const target = isAbsolute(path) ? path : join(home, path);
      const rel = relative(realpathSync(home), target);
      if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        throw new TestkitError(
          "ERR_WORLD_OUTSIDE",
          "the path is outside the synthetic home folder",
        );
      }
      return rel.split(sep).join("/");
    },
    async cleanup(): Promise<void> {
      if (!root.startsWith(realpathSync(options.parent ?? tmpdir())) || !root.includes(PREFIX)) {
        throw new TestkitError(
          "ERR_WORLD_CLEANUP",
          "refusing to remove a folder that this world did not make",
        );
      }
      // At the very end of a program Node writes into the home what it has compiled. A folder that gets a new file while it is removed would
      // stay for good, so it is tried again for some seconds.
      rmSync(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 });
    },
  };
}
