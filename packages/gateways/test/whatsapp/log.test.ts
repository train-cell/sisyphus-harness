/** The log of the plugin: it rotates past its size, keeps the number of files it says, and holds no word of a person (plan H15, R37). */
import { execFileSync } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SimClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LOG_FILES,
  LOG_LIMIT_BYTES,
  loggedNote,
  PluginLog,
  seldomNoted,
} from "../../src/whatsapp/log.ts";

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

  it("a pipe in the place of the log gets nothing: a pipe that nobody reads would hold the whole channel", () => {
    const log = new PluginLog(appHome);
    execFileSync("mkfifo", [log.file]);
    // The test reads the pipe without waiting, so a writer is not held here either: it would be seen by what it has written.
    const reader = openSync(log.file, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      loggedNote(
        log,
        new SimClock("2026-12-25T07:00:00Z"),
      )({ what: "message_refused", code: "ERR_REFUSED", detail: "" });
      expect(readSync(reader, Buffer.alloc(100))).toBe(0);
    } finally {
      closeSync(reader);
    }
  });

  it("a log that cannot be written stops nothing: the channel notes and goes on", () => {
    const log = new PluginLog(appHome);
    mkdirSync(log.file);
    const note = loggedNote(log, new SimClock("2026-12-25T07:00:00Z"));
    expect(() => note({ what: "message_refused", code: "ERR_REFUSED", detail: "x" })).not.toThrow();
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

  it("strangers do not push the owner's lines out: of what they decide only the 1st, 2nd, 4th, 8th … of a day is written, and the rest is written each time", () => {
    const log = new PluginLog(appHome);
    const clock = new SimClock("2026-12-25T07:00:00Z");
    const terminal: string[] = [];
    const note = seldomNoted(clock, (event) => {
      loggedNote(log, clock)(event);
      terminal.push(event.code);
    });
    note({ what: "answer_failed", code: "ERR_OF_THE_OWNER", detail: "x" });
    // Without the count these lines alone are more than all the files of the log hold.
    for (let at = 0; at < 3000; at += 1) {
      note({ what: "message_refused", code: "unknown_sender", detail: "text" });
      note({ what: "message_unreadable", code: "ERR_LID_WITHOUT_ALIAS", detail: "x" });
      note({ what: "loop_failed", code: "ERR_KERNEL_AWAY", detail: "x" });
    }
    const lines = readFileSync(log.file, "utf8").trimEnd().split("\n");
    expect(lines[0]).toContain("ERR_OF_THE_OWNER");
    expect(existsSync(`${log.file}.1`)).toBe(false);
    // 1, 2, 4 … 2048 of each kind.
    expect(lines).toHaveLength(1 + 3 * 12);
    expect(terminal).toHaveLength(lines.length);
    // What is the owner's own matter is written each time, also the alerts that nobody is subscribed to.
    for (let at = 0; at < 3; at += 1) {
      note({ what: "answer_failed", code: "ERR_OF_THE_OWNER", detail: "x" });
      note({ what: "message_refused", code: "ERR_NOT_SUBSCRIBED", detail: "x" });
    }
    expect(terminal).toHaveLength(lines.length + 6);
    // A new day begins again, so that the owner who looks today finds the reason of today.
    clock.advance(86_400_000);
    note({ what: "message_unreadable", code: "ERR_LID_WITHOUT_ALIAS", detail: "x" });
    expect(terminal).toHaveLength(lines.length + 7);
  });
});
