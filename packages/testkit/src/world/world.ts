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
  readonly projects: { workNotes: WorldProject; archiveNotes: WorldProject; ledger: WorldProject };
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

const DEFAULT_TEMPLATES = fileURLToPath(
  new URL("../../../../evals/dev/demo/templates", import.meta.url),
);
const PREFIX = "harness-world-";

interface ProjectSpec {
  key: "workNotes" | "archiveNotes" | "ledger";
  home: string;
  template: string;
  branch: string;
  date: string;
}

const SPECS: ProjectSpec[] = [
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
  return execFileSync("git", args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export async function createSyntheticWorld(options: WorldOptions = {}): Promise<SyntheticWorld> {
  const root = realpathSync(mkdtempSync(join(options.parent ?? tmpdir(), PREFIX)));
  const home = join(root, "home");
  const appHome = join(home, BRAND.homeDir);
  const templates = options.templates ?? DEFAULT_TEMPLATES;
  mkdirSync(appHome, { recursive: true });
  const projects = {} as Record<ProjectSpec["key"], WorldProject>;
  for (const spec of SPECS) {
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
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    APP_HOME: appHome,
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
      if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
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
      rmSync(root, { recursive: true, force: true });
    },
  };
}
