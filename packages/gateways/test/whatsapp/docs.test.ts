/**
 * The guide of the channel names what binds it (plan §13, R57): what it does and does not do, the notice, the switch, the paths of its files,
 * and the rows that stay pending-live. The names are read from the code's own constants, so that a renamed switch, folder or library is
 * noticed here and not by a reader.
 */
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MAX_DIFF_CHARS, MAX_DIFF_LINES } from "../../src/whatsapp/change-answer.ts";
import { SOCKET_LIBRARY, WHATSAPP_FLAG } from "../../src/whatsapp/loader.ts";
import { pluginFolder } from "../../src/whatsapp/paths.ts";
import { UNDO_WINDOW_MS } from "../../src/whatsapp/undo.ts";

const GUIDE = readFileSync(
  fileURLToPath(new URL("../../../../docs/guides/WHATSAPP.md", import.meta.url)),
  "utf8",
);

describe("the guide", () => {
  it("has the sections that bind the channel: what it does, where its files are, the notice, and what is not in this build", () => {
    for (const heading of [
      "## What it does today",
      "## Where its files are",
      "## Notice",
      "## Not in this build",
    ])
      expect(GUIDE).toContain(heading);
  });

  it("names the owner's file, its keys, its defaults and its limits, and that the owner's own chat is a destination", () => {
    for (const text of [
      "owner.json",
      "0600",
      "subscriptions.destinations",
      "subscriptions.max_days",
      "timezone",
      "aliases",
      "64 KiB",
      "The owner's own chat is allowed as a destination",
    ])
      expect(GUIDE).toContain(text);
  });

  it("names the two modes and how one is chosen, the owner's numbers in the file, the status lines, and that tests stay in mock mode", () => {
    for (const text of [
      "`APP_GATEWAY_MODE=mock`",
      "`APP_GATEWAY_MODE=library`",
      "a session is paired on this computer",
      "| `owner` |",
      "| `account` |",
      "the paired session's own number",
      "`gateway whatsapp status`",
      "paired:",
      "connected:",
      "connection.json",
      "Tests and demos set `APP_GATEWAY_MODE=mock`",
      "library/node_modules/baileys",
      "--ignore-scripts",
      "--wait",
      "stand-in",
    ])
      expect(GUIDE).toContain(text);
  });

  it("names the two ways to pair, the code for the phone to scan and the phone number, and what a narrow terminal does", () => {
    for (const text of ["the QR code", "the phone number", "narrower than the code"])
      expect(GUIDE).toContain(text);
  });

  it("says what the phone can do with a change of the harness, what a stolen phone could do, and how to end it", () => {
    for (const text of [
      "## What the phone can do with a change of the harness",
      "`approve SIS-n CODE`",
      "`rollback SIS-n`",
      `${UNDO_WINDOW_MS / 60_000 === 10 ? "ten" : "?"} minutes`,
      `more than ${MAX_DIFF_LINES} lines or ${MAX_DIFF_CHARS.toLocaleString("en")} characters`,
      "### If your phone is lost or stolen",
      "`gateway whatsapp deny-approvals`",
      `\`flags set ${WHATSAPP_FLAG.flag_id} off\``,
      "`undo.json`",
    ])
      expect(GUIDE).toContain(text);
    expect(GUIDE).not.toContain("does not roll back from the phone");
  });

  it("the guide names no environment variable that a person could use to load another file", () => {
    expect(GUIDE).not.toContain("APP_WHATSAPP_LIBRARY_MODULE");
    expect(GUIDE).not.toContain("APP_PAIRING_TIMEOUT_MS");
  });

  it("names what a second copy of each command does: one job, one pause, one subscription, no change to the memory", () => {
    for (const text of [
      "## Second deliveries",
      "remind me",
      "stop the reminder",
      "`/subscribe`",
      "`/recall`",
      "reminders.json.damaged-",
    ])
      expect(GUIDE).toContain(text);
  });

  it("names the library as it was read: its version, licence, install scripts and native code, and that it was not installed", () => {
    for (const text of [
      "Baileys 7.3.0",
      "416cacc7d32357ee1e6b76d89f13683efb5dd8aa",
      "MIT",
      "preinstall",
      "better-sqlite3",
      "not installed and not loaded",
      "lib/Socket/index.d.ts:2",
    ])
      expect(GUIDE).toContain(text);
  });

  it("names the switch by the flag that the code reads, and says that it is off by default", () => {
    expect(GUIDE).toContain(WHATSAPP_FLAG.flag_id);
    expect(GUIDE).toMatch(/Off by default/u);
  });

  it("names the mode that is the only one, as the code takes it", () => {
    expect(GUIDE).toContain("APP_GATEWAY_MODE=mock");
  });

  it("names the paths of the plugin as the code makes them", () => {
    const folder = relative("/home", pluginFolder("/home"));
    expect(folder).toBe("gateways/whatsapp");
    expect(GUIDE).toContain(`$APP_HOME/${folder}/`);
    expect(GUIDE).toContain("tmp/");
  });

  it("names the library that is pending-live, and the owner's check of it before a real use", () => {
    expect(GUIDE).toMatch(new RegExp(SOCKET_LIBRARY, "iu"));
    expect(GUIDE).toContain("pending-live");
    expect(GUIDE).toMatch(/licence/u);
  });
});
