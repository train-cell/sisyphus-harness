/**
 * Several workers begin and end at the same moment, and each needs a copy. Git reads the entries of all copies when it makes one, takes one
 * away or changes a branch, and it breaks off when another git is still writing such an entry. That moment is too short to be met by a test,
 * so this one lets every git write down when it began and ended, and looks whether two of these commands ever ran at once.
 */
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { git, Site } from "./support/site.ts";

/** Git itself keeps this record, one file for each program, when the environment asks for it. */
const TRACE = "GIT_TRACE2_EVENT";
interface Ran {
  readonly words: readonly string[];
  readonly from: number;
  readonly to: number;
}

let site: Site;
let folder: string;
beforeEach(async () => {
  site = await Site.open();
  folder = join(site.project, "../traces");
  mkdirSync(folder);
});
afterEach(async () => {
  delete process.env[TRACE];
  await site.close();
});

/** Microseconds, which a date of JavaScript would cut off. */
const timeOf = (text: string): number =>
  Date.parse(`${text.slice(0, 19)}Z`) * 1_000 + Number(text.slice(20, 26));

function ran(): readonly Ran[] {
  return readdirSync(folder).flatMap((name) => {
    const events = readFileSync(join(folder, name), "utf8")
      .trimEnd()
      .split("\n")
      .map(
        (line) => JSON.parse(line) as { sid: string; event: string; time: string; argv?: string[] },
      );
    const [first, last] = [events[0], events.at(-1)];
    // A git that another git has started works for that one. Its number has the number of that one before it.
    if (first === undefined || last === undefined || first.sid.includes("/")) return [];
    const words = events.find(({ event }) => event === "start")?.argv ?? [];
    return [{ words, from: timeOf(first.time), to: timeOf(last.time) }];
  });
}

it("one git after the other works on the list of copies, and one that fails stops nobody", async () => {
  const { stage, base } = site;
  const ids = ["a", "b", "c", "d"];
  const placeOf = (id: string, at: number) => ({ ...stage.placeFor(id, at), base });
  process.env[TRACE] = folder;
  await Promise.all(ids.map((id) => stage.copy(placeOf(id, 1))));
  const twice = expect(stage.copy(placeOf("a", 1))).rejects.toThrow("already exists");
  await Promise.all([
    twice,
    ...ids.map((id) => stage.drop(placeOf(id, 1))),
    ...ids.map((id) => stage.copy(placeOf(id, 2))),
    stage.back(),
  ]);
  await stage.forget("a", [1]);
  delete process.env[TRACE];
  expect(git(site.project, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(
    6,
  );
  const all = ran().filter(({ words }) =>
    words.some((word) => ["worktree", "branch", "checkout"].includes(word)),
  );
  expect(all.length).toBeGreaterThanOrEqual(15);
  const most = Math.max(
    ...all.map(({ from }) => all.filter((one) => one.from <= from && from < one.to).length),
  );
  expect(most).toBe(1);
});
