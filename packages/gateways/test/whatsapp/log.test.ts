/** The log of the plugin: it rotates past its size, keeps the number of files it says, and holds no word of a person (plan H15, R37). */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SimClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LOG_FILES, LOG_LIMIT_BYTES, loggedNote, PluginLog } from "../../src/whatsapp/log.ts";

describe("the plugin log", () => {
  let appHome: string;
  beforeEach(() => {
    appHome = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "plugin-log-"));
  });
  afterEach(() => {
    rmSync(appHome, { recursive: true, force: true });
  });

  it("writes past its size: it rotates, keeps only its number of files, and holds no word of a person", () => {
    const log = new PluginLog(appHome);
    const note = loggedNote(log, new SimClock("2026-12-25T07:00:00Z"));
    // The detail of each event holds the words of a person: none of them may reach the file.
    for (let at = 0; at < 1500; at += 1)
      note({ what: "message_refused", code: "ERR_REFUSED", detail: `Γιάννης ${at}: καλημέρα` });
    const names = [
      log.file,
      ...Array.from({ length: LOG_FILES - 1 }, (_, at) => `${log.file}.${at + 1}`),
    ];
    expect(names.filter(existsSync)).toEqual(names);
    expect(existsSync(`${log.file}.${LOG_FILES}`)).toBe(false);
    for (const name of names) {
      expect(statSync(name).size).toBeLessThanOrEqual(LOG_LIMIT_BYTES);
      expect(readFileSync(name, "utf8")).not.toContain("Γιάννης");
      expect(readFileSync(name, "utf8")).not.toContain("καλημέρα");
    }
  });

  it("the newest line is in the file being written, and a line is the time, what happened and its code", () => {
    const log = new PluginLog(appHome);
    const note = loggedNote(log, new SimClock("2026-12-25T07:00:00Z"));
    for (let at = 0; at < 400; at += 1)
      note({ what: "answer_failed", code: "ERR_BEFORE", detail: "x" });
    note({ what: "limit_reached", code: "ERR_LAST", detail: "Μαρία" });
    const lines = readFileSync(log.file, "utf8").trimEnd().split("\n");
    expect(lines.at(-1)).toBe("2026-12-25T07:00:00.000Z limit_reached ERR_LAST");
    expect(readFileSync(log.file, "utf8")).not.toContain("Μαρία");
  });
});
