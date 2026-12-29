/** `servers add` and `servers remove`: a server that the person names is written into their own file, checked as a run checks one that it reads (plan M1.9). */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { folderWith, removeFolders } from "../../importers/test/support/folder.ts";
import { type Around, cli } from "./support/terminal.ts";

afterEach(() => removeFolders());

const { PATH = "" } = process.env;
const place = (files: Readonly<Record<string, string>> = {}): Around & { appHome: string } => {
  const appHome = folderWith(files);
  return { appHome, env: { PATH, APP_HOME: appHome } };
};
const fileOf = (appHome: string) => join(appHome, "config", "mcp.json");
const serversIn = (appHome: string) => JSON.parse(readFileSync(fileOf(appHome), "utf8"));
// Made up at run time, as a key looks like: nothing here may be a real one.
const KEY = ["sk-", "9f2c".repeat(4), "77ab"].join("");

describe("servers", () => {
  it("can be the first command of a person: there is nothing yet, and no fault is told", async () => {
    const appHome = join(place().appHome, "not", "there yet");
    const around = { env: { PATH, APP_HOME: appHome }, cwd: folderWith({}) };
    const said = await cli(["servers", "--json"], around);
    expect([said.exit, said.err]).toEqual([0, ""]);
    expect(JSON.parse(said.out)).toMatchObject({ servers: [], notes: [] });
    const shown = await cli(["servers"], around);
    expect([shown.exit, shown.err]).toEqual([0, ""]);
    expect(shown.out).not.toContain("not there");
    // Whoever only looks makes nothing.
    expect(existsSync(appHome)).toBe(false);
  });
});

describe("servers add", () => {
  it("writes a program with the words after -- into the own file, in private mode", async () => {
    const at = place();
    const said = await cli(
      ["servers", "add", "docs", "--", "npx", "-y", "docs-server", "--port", "3"],
      at,
    );
    expect(said.exit, said.err).toBe(0);
    expect(serversIn(at.appHome)).toEqual({
      mcpServers: { docs: { command: "npx", args: ["-y", "docs-server", "--port", "3"] } },
    });
    expect(statSync(fileOf(at.appHome)).mode & 0o777).toBe(0o600);
    expect(said.out).toContain("config/mcp.json");
    // Nothing is started by writing it: a run asks before a program of the server starts.
    expect(said.out).toContain("Nothing is started");
  });

  it("can be the first command of a person: it begins the home, for this person alone", async () => {
    const { appHome: beside } = place();
    const appHome = join(beside, "not", "there yet");
    const said = await cli(["servers", "add", "docs", "--", "x"], {
      env: { PATH, APP_HOME: appHome },
    });
    expect(said.exit, said.err).toBe(0);
    expect(serversIn(appHome)).toEqual({ mcpServers: { docs: { command: "x" } } });
    for (const folder of [appHome, join(appHome, "config")])
      expect(statSync(folder).mode & 0o777).toBe(0o700);
  });

  it("writes each variable of --env by its name, the value after the first =", async () => {
    const at = place();
    const said = await cli(
      ["servers", "add", "docs", "--env", "LOG=debug", "--env", "OPTS=a=b", "--", "x"],
      at,
    );
    expect(said.exit, said.err).toBe(0);
    expect(serversIn(at.appHome).mcpServers.docs).toEqual({
      command: "x",
      env: { LOG: "debug", OPTS: "a=b" },
    });
    const bad = await cli(["servers", "add", "docs", "--env", "NOEQUALS", "--", "x"], at);
    expect(bad.exit).toBe(2);
    expect(bad.screen).not.toContain("NOEQUALS");
  });

  it("writes an address that is https, and keeps what the file has already", async () => {
    const at = place({
      "config/mcp.json": JSON.stringify({
        mcpServers: { old: { command: "tool" } },
        keep: "yes",
      }),
    });
    const said = await cli(
      ["servers", "add", "web", "--address", "https://docs.example/mcp", "--json"],
      at,
    );
    expect(said.exit, said.err).toBe(0);
    expect(said.json()).toMatchObject({ name: "web", kind: "http", path: "config/mcp.json" });
    expect(serversIn(at.appHome)).toEqual({
      mcpServers: {
        old: { command: "tool" },
        web: { type: "http", url: "https://docs.example/mcp" },
      },
      keep: "yes",
    });
  });

  it("takes a name that is there already only with --replace", async () => {
    const at = place();
    await cli(["servers", "add", "docs", "--", "first"], at);
    const again = await cli(["servers", "add", "docs", "--", "second"], at);
    expect(again.exit).toBe(2);
    expect(again.err).toContain("--replace");
    expect(serversIn(at.appHome).mcpServers.docs).toEqual({ command: "first" });
    const replaced = await cli(["servers", "add", "docs", "--replace", "--", "second"], at);
    expect(replaced.exit, replaced.err).toBe(0);
    expect(serversIn(at.appHome).mcpServers.docs).toEqual({ command: "second" });
  });

  it("refuses a key in the settings, names the variable and never the key, and writes nothing", async () => {
    const at = place();
    const said = await cli(["servers", "add", "docs", "--env", `API_KEY=${KEY}`, "--", "x"], at);
    expect(said.exit).toBe(2);
    expect(said.err).toContain("API_KEY");
    expect(said.screen).not.toContain(KEY);
    expect(() => readFileSync(fileOf(at.appHome), "utf8")).toThrow("ENOENT");
    const inWords = await cli(["servers", "add", "docs", "--", "tool", `--token=${KEY}`], at);
    expect(inWords.exit).toBe(2);
    expect(inWords.screen).not.toContain(KEY);
    expect(() => readFileSync(fileOf(at.appHome), "utf8")).toThrow("ENOENT");
  });

  it("takes an address on this computer without https, as a model server may be", async () => {
    const at = place();
    const said = await cli(["servers", "add", "local", "--address", "http://127.0.0.1:9/mcp"], at);
    expect(said.exit, said.err).toBe(0);
    expect(serversIn(at.appHome).mcpServers.local).toEqual({
      type: "http",
      url: "http://127.0.0.1:9/mcp",
    });
  });

  it("refuses a key in the address, and an address without https, and writes nothing", async () => {
    for (const [address, says] of [
      [`https://docs.example/mcp?token=${KEY}`, "credential"],
      [`https://docs.example/mcp?api_key=${KEY}`, "credential"],
      ["http://docs.example/mcp", "https"],
    ] as const) {
      const at = place();
      const said = await cli(["servers", "add", "docs", "--address", address], at);
      expect(said.exit).toBe(2);
      expect(said.err).toContain(says);
      expect(said.screen).not.toContain(KEY);
      expect(() => readFileSync(fileOf(at.appHome), "utf8")).toThrow("ENOENT");
    }
  });

  it.each([
    ["no command and no address", ["servers", "add", "docs"], "--address"],
    [
      "both a command and an address",
      ["servers", "add", "docs", "--address", "https://a.example/mcp", "--", "x"],
      "not both",
    ],
    [
      "an address written as a word",
      ["servers", "add", "docs", "https://a.example/mcp"],
      "--address",
    ],
    ["a name with a space", ["servers", "add", "my docs", "--", "x"], "name"],
  ])("refuses %s with a reason, and exit 2", async (_title, words, says) => {
    const at = place();
    const said = await cli(words, at);
    expect(said.exit).toBe(2);
    expect(said.err).toContain(says);
  });
});

describe("servers remove", () => {
  it("takes one server out and keeps the others", async () => {
    const at = place();
    await cli(["servers", "add", "a", "--", "one"], at);
    await cli(["servers", "add", "b", "--address", "https://b.example/mcp"], at);
    const said = await cli(["servers", "remove", "a"], at);
    expect(said.exit, said.err).toBe(0);
    expect(serversIn(at.appHome).mcpServers).toEqual({
      b: { type: "http", url: "https://b.example/mcp" },
    });
  });

  it("says so when the server is not there, and changes nothing", async () => {
    const at = place();
    await cli(["servers", "add", "a", "--", "one"], at);
    const said = await cli(["servers", "remove", "nope"], at);
    expect(said.exit).toBe(2);
    expect(said.err).toContain("no server nope");
    expect(serversIn(at.appHome).mcpServers).toEqual({ a: { command: "one" } });
  });
});
