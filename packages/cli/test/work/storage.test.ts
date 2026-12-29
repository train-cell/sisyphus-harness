/**
 * The folders that the harness keeps under its home (`GET /storage`): each row is a path under the home with its size, and says whether
 * it may go. The count is bounded in time and in files, runs off the main thread, and never follows a link.
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  newestBackup,
  STORAGE_CAPS,
  STORAGE_ROWS,
  storageOf,
  walkSizes,
} from "../../src/work/storage.ts";

const homes: string[] = [];
afterAll(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true });
});
const home = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "storage-"));
  homes.push(folder);
  return folder;
};
const put = (file: string, bytes: number): void => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, Buffer.alloc(bytes, 97));
};
const ROOMY = { maxFiles: 1_000_000, maxMs: 60_000 };

describe("the table of the folders", () => {
  it("has one row for each path under the home, a key that is used once, and no way out of the home", () => {
    const ids = STORAGE_ROWS.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { id, path } of STORAGE_ROWS) {
      expect(normalize(path).startsWith("..")).toBe(false);
      expect(path.startsWith("/")).toBe(false);
      expect(id).toMatch(/^[a-z][a-z0-9_]*$/);
    }
  });

  it.each([
    // The ledger, and the files beside it without which the last changes are gone.
    ["state", "never"],
    ["config", "never"],
    ["SOUL.md", "never"],
    // The homes of the tool servers are in it, with what those keep there.
    ["run", "never"],
    // The newest copy is the way back from a broken ledger.
    ["state/backups", "older"],
    // A run that works writes into these, or reads out of them.
    ["logs", "stopped"],
    ["scratch", "stopped"],
    ["recordings", "stopped"],
    ["cache", "stopped"],
    ["plugins/voice/tmp", "stopped"],
  ])("says of %s that it may go: %s", (path, may) => {
    expect(STORAGE_ROWS.find((row) => row.path === path)?.may).toBe(may);
  });

  it("says of nothing that it may go while the harness works", () => {
    expect(STORAGE_ROWS.map(({ may }) => may)).not.toContain("may");
  });
});

describe("the count of a home", () => {
  it("a fresh home has every row missing, and nothing is counted", async () => {
    const answer = await storageOf(home(), ROOMY);
    expect(answer.rows.map(({ state }) => state)).toEqual(STORAGE_ROWS.map(() => "missing"));
    expect(answer.complete).toBe(true);
    expect(answer.backup).toBeNull();
  });

  it("the size of a folder is the sum of its files, and the count of files is the number of files", async () => {
    const folder = home();
    put(join(folder, "config", "models.json"), 300);
    put(join(folder, "config", "nested", "limits.json"), 200);
    put(join(folder, "logs", "a.log"), 1_000);
    const answer = await storageOf(folder, ROOMY);
    const row = (path: string) => answer.rows.find((one) => one.path === path);
    expect([row("config")?.bytes, row("config")?.files, row("config")?.state]).toEqual([
      500,
      2,
      "counted",
    ]);
    expect([row("logs")?.bytes, row("logs")?.files]).toEqual([1_000, 1]);
  });

  it("a link is counted as a link with its own size, and what it points to is never counted", async () => {
    const folder = home();
    const outside = home();
    put(join(outside, "big.bin"), 50_000);
    mkdirSync(join(folder, "logs"), { recursive: true });
    symlinkSync(outside, join(folder, "logs", "elsewhere"));
    symlinkSync(join(outside, "big.bin"), join(folder, "logs", "big.link"));
    const answer = await storageOf(folder, ROOMY);
    const logs = answer.rows.find(({ path }) => path === "logs");
    expect(logs?.bytes ?? 0).toBeLessThan(50_000);
    expect(logs?.files ?? 0).toBeLessThanOrEqual(2);
  });

  it("what has a row of its own counts there, and not a second time in the folder around it", async () => {
    const folder = home();
    put(join(folder, "state", "ledger.sqlite"), 100);
    put(join(folder, "state", "ledger.sqlite-wal"), 30);
    put(join(folder, "state", "backups", "ledger-v3-1000-aaaaaaaa.sqlite"), 7);
    const { rows } = await storageOf(folder, ROOMY);
    const of = (path: string) => rows.find((row) => row.path === path);
    expect([of("state")?.bytes, of("state")?.files]).toEqual([130, 2]);
    expect([of("state/backups")?.bytes, of("state/backups")?.files]).toEqual([7, 1]);
  });

  it("names what lies in the home and has no row", async () => {
    const folder = home();
    put(join(folder, "config", "models.json"), 1);
    put(join(folder, "plugins", "voice", "tmp", "a.wav"), 1);
    put(join(folder, "a-folder-of-tomorrow", "b"), 1);
    put(join(folder, "plugins", "other", "c"), 1);
    expect((await storageOf(folder, ROOMY)).others).toEqual([
      "a-folder-of-tomorrow",
      "plugins/other",
    ]);
  });

  it("a folder that cannot be read is not called complete, and not missing", async () => {
    const folder = home();
    put(join(folder, "logs", "a.log"), 10);
    put(join(folder, "logs", "closed", "b.log"), 10);
    chmodSync(join(folder, "logs", "closed"), 0);
    try {
      const { rows, complete } = await storageOf(folder, ROOMY);
      expect(rows.find(({ path }) => path === "logs")).toMatchObject({ state: "partly", files: 1 });
      expect(complete).toBe(false);
    } finally {
      chmodSync(join(folder, "logs", "closed"), 0o700);
    }
  });

  it("one very large folder does not take the time of the folders after it", async () => {
    const folder = home();
    // One after the other, the first folder alone would need far more than the cap.
    for (let i = 0; i < 400; i++)
      for (let j = 0; j < 100; j++) put(join(folder, "large", `${i}`, `${j}`), 1);
    for (const name of ["b", "c", "d"]) put(join(folder, name, "one.txt"), 5);
    const roots = ["large", "b", "c", "d"].map((name) => join(folder, name));
    // On a busy computer the cap can be over before anything was read. The first one that is enough for the small folders is not
    // enough for the large one: one after the other, they would only be there together with it.
    for (let maxMs = 20; ; maxMs *= 2) {
      const [large, ...small] = await walkSizes(roots, { maxFiles: 1_000_000, maxMs });
      if (maxMs < 5_000 && small.some(({ complete }) => !complete)) continue;
      expect(large?.complete).toBe(false);
      expect(small.map(({ files, complete }) => [files, complete])).toEqual([
        [1, true],
        [1, true],
        [1, true],
      ]);
      break;
    }
  });

  it("the count stops at the file cap, and says so", async () => {
    const folder = home();
    for (let i = 0; i < 20; i++) put(join(folder, "logs", `${i}.log`), 10);
    const [counted] = await walkSizes([join(folder, "logs")], { maxFiles: 5, maxMs: 60_000 });
    expect(counted).toMatchObject({ files: 5, complete: false });
  });

  it("the count stops at the time cap, and says so", async () => {
    const folder = home();
    put(join(folder, "logs", "a.log"), 10);
    const [counted] = await walkSizes([join(folder, "logs")], { maxFiles: 1_000, maxMs: 0 });
    expect(counted).toMatchObject({ files: 0, complete: false });
  });

  it("a folder that is not counted in time shows so, and the rest of the page is not held up", async () => {
    const folder = home();
    put(join(folder, "logs", "a.log"), 10);
    const answer = await storageOf(folder, { maxFiles: STORAGE_CAPS.maxFiles, maxMs: 0 });
    expect(answer.complete).toBe(false);
    expect(answer.rows.length).toBe(STORAGE_ROWS.length);
  });

  it("the walk runs off the main thread: a timer on the main thread still runs while it counts", async () => {
    const folder = home();
    for (let i = 0; i < 3_000; i++) put(join(folder, "logs", `${i}.log`), 1);
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
    }, 1);
    try {
      await walkSizes([join(folder, "logs")], ROOMY);
    } finally {
      clearInterval(timer);
    }
    expect(ticks).toBeGreaterThan(0);
  });
});

describe("the newest copy of the ledger", () => {
  it("is the one with the latest time in its name; other names are not copies", () => {
    const folder = home();
    const backups = join(folder, "state", "backups");
    put(join(backups, "ledger-v3-1000-aaaaaaaa.sqlite"), 10);
    put(join(backups, "ledger-v4-2000-bbbbbbbb.sqlite"), 20);
    put(join(backups, "notes.txt"), 5);
    expect(newestBackup(folder)).toEqual({
      path: "state/backups/ledger-v4-2000-bbbbbbbb.sqlite",
      at_ms: 2_000,
      bytes: 20,
    });
  });

  it("is null when there is no copy", () => {
    expect(newestBackup(home())).toBeNull();
  });

  it("a folder of the copies that cannot be read is an error, and not 'there is no copy'", () => {
    const folder = home();
    const backups = join(folder, "state", "backups");
    put(join(backups, "ledger-v3-1000-aaaaaaaa.sqlite"), 10);
    chmodSync(backups, 0);
    try {
      expect(() => newestBackup(folder)).toThrow(/EACCES/);
    } finally {
      chmodSync(backups, 0o700);
    }
  });
});
