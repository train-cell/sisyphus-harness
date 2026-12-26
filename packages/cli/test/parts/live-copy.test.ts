/**
 * The live copy of the hooks (plan §12, points 4 and 5): a version that is no longer live stays a day after it was last seen live, and beside
 * a version folder that is damaged the store's version is written.
 * stands in: none. The store, the kernel and the copy are the program's own; the test changes the folders as a damage or an edit would.
 */
import { existsSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readApprovals } from "@harness/hooks";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { writeLiveHooks } from "../../src/parts/live-hooks.ts";
import { hookFolders } from "../../src/work/hook-places.ts";
import { Changes, folderTexts, HOOK_PLACE } from "../support/changes.ts";
import { Workshop } from "../support/workshop.ts";

const GUARD = fileURLToPath(new URL("./fixtures/guard-hook", import.meta.url));
const HOOK = "grown-guard";
const DAY_MS = 24 * 60 * 60 * 1000;

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  const changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  await changes.tried("grown-guard-1", HOOK, folderTexts(GUARD), HOOK_PLACE);
}, 900_000);
afterAll(() => shop.close());

/** The copy of the live hooks, made the way the program makes it. */
const copy = () => writeLiveHooks(shop.at.system, shop.at.home, hookFolders(shop.at.home));

/** The version folders in the copy: each holds the hook of this ID in a folder of its name. */
function versionsOf(): string[] {
  const root = join(shop.at.home, "hooks-live");
  return readdirSync(root)
    .filter((name) => !name.startsWith("."))
    .map((name) => join(root, name))
    .filter((folder) => existsSync(join(folder, HOOK, "hook.json")));
}

/** The hook of this ID that the store has live now, as its files lie in the store. */
const liveFile = (name: string) => join(shop.at.home, "store", "artifacts", HOOK, "live", name);

/** Sets the time at which a version folder was last written (or last seen live), as if it were that many days ago. */
function seenDaysAgo(folder: string, days: number): void {
  const at = (Date.now() - days * DAY_MS) / 1000;
  utimesSync(folder, at, at);
}

describe("a version that is no longer live stays a day after it was last seen live", () => {
  it("a version live until now and replaced now stays; a day after it was last seen live, it goes", async () => {
    await copy();
    const [first] = versionsOf();
    expect(first, "the live hook has a version folder").toBeDefined();
    if (first === undefined) return;
    // Written two days ago, and live until now: the look that sees it live says so.
    seenDaysAgo(first, 2);
    await copy();
    // The owner's live file is edited, so the live part is another version now.
    const hook = liveFile("guard.mjs");
    writeFileSync(hook, `${readFileSync(hook, "utf8")}\n// one more line\n`);
    await copy();
    expect(versionsOf()).toHaveLength(2);
    expect(existsSync(first), "last seen live just now: it stays").toBe(true);
    // Last seen live more than a day ago: the next look takes it away.
    seenDaysAgo(first, 2);
    await copy();
    expect(existsSync(first), "last seen live two days ago: it is gone").toBe(false);
    expect(versionsOf()).toHaveLength(1);
  }, 300_000);
});

describe("beside a damaged version folder the store's version is written, and a run that reads the damaged one loses nothing", () => {
  /** The guard that a look gives, with the bytes of both of its files. */
  const given = (folders: readonly string[]) =>
    folders.map((folder) =>
      ["guard.mjs", "hook.json"].map((name) =>
        existsSync(join(folder, HOOK, name))
          ? readFileSync(join(folder, HOOK, name), "utf8")
          : null,
      ),
    );
  const ofStore = () => [
    ["guard.mjs", "hook.json"].map((name) => readFileSync(liveFile(name), "utf8")),
  ];

  it("one changed byte: the look gives the store's bytes, the damaged folder stays for whoever reads it, and goes after a day", async () => {
    const [folder] = await copy();
    if (folder === undefined) throw new Error("the live hook has no version folder");
    const file = join(folder, HOOK, "guard.mjs");
    writeFileSync(file, `x${readFileSync(file, "utf8")}`);
    const damaged = readFileSync(file, "utf8");
    const next = await copy();
    expect(given(next)).toEqual(ofStore());
    expect(existsSync(file) && readFileSync(file, "utf8")).toBe(damaged);
    // The same one is given again: a damaged folder is not a reason for one more folder at each look.
    expect(await copy()).toEqual(next);
    seenDaysAgo(folder, 2);
    expect(await copy()).toEqual(next);
    expect(existsSync(folder)).toBe(false);
  }, 300_000);

  it("a missing file: the look gives the whole version", async () => {
    const [folder] = await copy();
    if (folder === undefined) throw new Error("the live hook has no version folder");
    rmSync(join(folder, HOOK, "hook.json"));
    expect(given(await copy())).toEqual(ofStore());
  }, 300_000);

  it("runs that begin at the same moment all read the store's bytes, whoever puts the version right", async () => {
    for (let round = 0; round < 20; round += 1) {
      const [folder] = await copy();
      if (folder === undefined) throw new Error("the live hook has no version folder");
      writeFileSync(join(folder, HOOK, "guard.mjs"), "// χαλασμένο\n");
      const begun = Array.from({ length: 6 }, async () => given(await copy()));
      for (const one of await Promise.all(begun)) expect(one, `round ${round}`).toEqual(ofStore());
    }
  }, 300_000);
});

describe("a part whose files do not read is put away anyway", () => {
  it("with its hook.json gone: it is put away, and the words say that its yes could not be taken back and which command takes it back", async () => {
    const approved = await shop.cli(["hooks", "approve", HOOK, "--yes"]);
    expect(approved.exit, approved.screen).toBe(0);
    rmSync(liveFile("hook.json"));
    const off = await shop.cli(["plugin", "off", HOOK]);
    expect(off.exit, off.screen).toBe(0);
    expect(off.screen).toContain("could not be taken back");
    expect(off.screen).toContain("hooks withdraw");
    // Nothing took the yes back: it is still there, and the command that takes it back is the one that the words name.
    expect((await readApprovals(shop.at.home)).has(HOOK)).toBe(true);
  }, 300_000);
});
