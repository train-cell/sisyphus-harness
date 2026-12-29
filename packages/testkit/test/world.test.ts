import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findProjects } from "../src/demo/tools.ts";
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

  it("is removed also while a program that is just ending still writes into it", async () => {
    const world = await createSyntheticWorld();
    // So does Node at the end of every program: it stores what it has compiled, one file after the other.
    const writes = `
      const { writeFileSync } = require("node:fs");
      process.stdout.write("begins");
      for (let at = 0; at < 50_000 && process.uptime() < 2; at++)
        try { writeFileSync(process.argv[1] + "/" + at, "x"); } catch { break; }`;
    const writer = spawn(process.execPath, ["-e", writes, world.home], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    const ended = once(writer, "exit");
    await once(writer.stdout, "data");
    await world.cleanup();
    await ended;
    expect(existsSync(world.root)).toBe(false);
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

  it("holds two projects with one Greek name in the two Unicode forms, and both are found", async () => {
    const world = await createSyntheticWorld();
    try {
      const { diary, archiveDiary } = world.projects;
      expect(diary.name).not.toBe(archiveDiary.name);
      expect(diary.name.normalize("NFC")).toBe(archiveDiary.name.normalize("NFC"));
      for (const form of ["NFC", "NFD"])
        expect(findProjects(world.home, "ημερολόγιο".normalize(form)), form).toEqual([
          archiveDiary.home,
          diary.home,
        ]);
      expect(git(diary.root, "log", "--format=%s")).toBe("Import work/ημερολόγιο");
    } finally {
      await world.cleanup();
    }
  });

  it("knows which names lie inside: two dots may start a name", async () => {
    const world = await createSyntheticWorld();
    try {
      expect(world.relative("..αρχείο/α.txt")).toBe("..αρχείο/α.txt");
      expect(() => world.relative("../α.txt")).toThrow(/ERR_WORLD_OUTSIDE/);
      expect(() => world.relative("..")).toThrow(/ERR_WORLD_OUTSIDE/);
    } finally {
      await world.cleanup();
    }
  });

  it("gives programs only the mock gateway", async () => {
    const world = await createSyntheticWorld();
    await world.cleanup();
    expect(world.env.APP_GATEWAY_MODE).toBe("mock");
  });

  it.each([
    ["is missing", null, "ERR_WORLD_GIT_MISSING"],
    ["fails", '#!/bin/sh\n[ "$1" = commit ] && exit 3\nexit 0\n', "ERR_WORLD_GIT"],
  ])("leaves nothing behind when git %s, and says so", async (_title, program, code) => {
    const folder = mkdtempSync(join(tmpdir(), "world-test-"));
    const parent = join(folder, "parent");
    const bin = join(folder, "bin");
    mkdirSync(parent);
    mkdirSync(bin);
    if (program !== null) {
      writeFileSync(join(bin, "git"), program);
      chmodSync(join(bin, "git"), 0o755);
    }
    const path = process.env.PATH;
    process.env.PATH = bin;
    try {
      await expect(createSyntheticWorld({ parent })).rejects.toMatchObject({ code });
      expect(readdirSync(parent)).toEqual([]);
    } finally {
      process.env.PATH = path;
      rmSync(folder, { recursive: true, force: true });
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
