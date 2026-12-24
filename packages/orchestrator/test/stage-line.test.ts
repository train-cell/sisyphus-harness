/**
 * Several workers begin and end at the same moment, and each needs a copy. Git reads the entries of all copies when it makes one, takes one
 * away or changes a branch, and it breaks off when another git is still writing such an entry. That moment is too short to be met by a test,
 * so this one looks whether two of these commands ever run at once.
 */
import type * as context from "@harness/context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { git, Site } from "./support/site.ts";

const seen = vi.hoisted(() => ({ running: 0, most: 0, commands: 0 }));
vi.mock("@harness/context", async (original) => {
  const real = await original<typeof context>();
  const gitIn: typeof real.gitIn = (folder) => {
    const run = real.gitIn(folder);
    return async (args) => {
      if (!args.some((word) => ["worktree", "branch", "checkout"].includes(word))) return run(args);
      seen.commands += 1;
      seen.running += 1;
      seen.most = Math.max(seen.most, seen.running);
      try {
        return await run(args);
      } finally {
        seen.running -= 1;
      }
    };
  };
  return { ...real, gitIn };
});

let site: Site;
beforeEach(async () => {
  site = await Site.open();
  Object.assign(seen, { running: 0, most: 0, commands: 0 });
});
afterEach(() => site.close());

it("one git after the other works on the list of copies, and one that fails stops nobody", async () => {
  const { stage, base } = site;
  const ids = ["a", "b", "c", "d"];
  const placeOf = (id: string, at: number) => ({ ...stage.placeFor(id, at), base });
  await Promise.all(ids.map((id) => stage.copy(placeOf(id, 1))));
  const twice = expect(stage.copy(placeOf("a", 1))).rejects.toThrow("already exists");
  await Promise.all([
    twice,
    ...ids.map((id) => stage.drop(placeOf(id, 1))),
    ...ids.map((id) => stage.copy(placeOf(id, 2))),
    stage.back(),
  ]);
  await stage.forget("a", [1]);
  expect(git(site.project, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(
    6,
  );
  expect(seen.commands).toBeGreaterThanOrEqual(15);
  expect(seen.most).toBe(1);
});
