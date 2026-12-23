import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createSyntheticWorld } from "../src/world/world.ts";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();
}

describe("synthetic world", () => {
  it("makes two projects with the same name in different places, and one with another name", async () => {
    const world = await createSyntheticWorld();
    try {
      expect(world.relative(world.projects.workNotes.root)).toBe("work/notes-api");
      expect(world.relative(world.projects.archiveNotes.root)).toBe("archive/notes-api");
      expect(world.relative(world.projects.ledger.root)).toBe("work/ledger");
      expect(world.projects.workNotes.name).toBe(world.projects.archiveNotes.name);
      expect(existsSync(`${world.projects.ledger.root}/package.json`)).toBe(true);
    } finally {
      await world.cleanup();
    }
  });

  it("keeps the history with fixed dates and a neutral identity, and the branch of each project", async () => {
    const world = await createSyntheticWorld();
    try {
      const root = world.projects.workNotes.root;
      expect(git(root, "log", "--format=%an <%ae> %aI")).toBe(
        "Synthetic Builder <builder@example.com> 2026-01-05T10:00:00Z",
      );
      expect(git(root, "rev-parse", "--abbrev-ref", "HEAD")).toBe("fix/pagination-bug");
      expect(git(world.projects.archiveNotes.root, "rev-parse", "--abbrev-ref", "HEAD")).toBe(
        "main",
      );
    } finally {
      await world.cleanup();
    }
  });

  it("gives the same commit IDs in two worlds, so that two runs start from the same revision", async () => {
    const first = await createSyntheticWorld();
    const second = await createSyntheticWorld();
    try {
      expect(git(first.projects.workNotes.root, "rev-parse", "HEAD")).toBe(
        git(second.projects.workNotes.root, "rev-parse", "HEAD"),
      );
    } finally {
      await first.cleanup();
      await second.cleanup();
    }
  });

  it("keeps Greek text in the files unchanged and points HOME and APP_HOME inside the world", async () => {
    const world = await createSyntheticWorld();
    try {
      expect(
        readFileSync(`${world.projects.archiveNotes.root}/test/paginate.test.js`, "utf8"),
      ).toContain("α");
      expect(world.env.HOME).toBe(world.home);
      expect(world.env.APP_HOME).toBe(world.appHome);
      expect(world.appHome.startsWith(world.home)).toBe(true);
      expect(world.env.GIT_CONFIG_GLOBAL).toBe("/dev/null");
    } finally {
      await world.cleanup();
    }
  });

  it("refuses a path outside its home folder, and removes only its own folder on cleanup", async () => {
    const world = await createSyntheticWorld();
    expect(() => world.relative("/etc/hosts")).toThrow(/ERR_WORLD_OUTSIDE/);
    const root = world.root;
    await world.cleanup();
    expect(existsSync(root)).toBe(false);
  });
});
