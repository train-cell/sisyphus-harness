/** `servers import`: a `server.json` of the registry of MCP becomes a server of the person, after they have seen what would start (f-more-2 §7). */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { folderWith, removeFolders } from "../../importers/test/support/folder.ts";
import { type Around, cli } from "./support/terminal.ts";

afterEach(() => removeFolders());

const { PATH = "" } = process.env;
const ofWeather = (more: Record<string, unknown> = {}) =>
  JSON.stringify({
    ...{ name: "io.example.people/weather", description: "The weather", version: "1.0.2" },
    packages: [
      {
        ...{ registryType: "npm", identifier: "@example/weather", version: "1.0.2" },
        transport: { type: "stdio" },
        packageArguments: [
          { type: "positional", valueHint: "folder", isRequired: true, isRepeated: true },
        ],
        environmentVariables: [
          { name: "LOG", default: "warn now" },
          { name: "REGION", description: "Where you are" },
        ],
      },
    ],
    ...more,
  });
const place = (around: Around = {}, text = ofWeather(), own: Record<string, string> = {}) => {
  const appHome = folderWith(own);
  const cwd = folderWith({ "server.json": text });
  const at: Around = { ...around, cwd, env: { PATH, APP_HOME: appHome } };
  const file = join(appHome, "config", "mcp.json");
  return {
    ...{ file, servers: () => JSON.parse(readFileSync(file, "utf8")).mcpServers },
    run: (...words: string[]) => cli(["servers", "import", ...words], at),
  };
};
const FOLDERS = ["--set", "folder=/work/a", "--set", "folder=/work/b c"];
const WRITTEN = {
  ...{
    command: "npx",
    args: ["--prefix=/", "-y", "@example/weather@1.0.2", "/work/a", "/work/b c"],
  },
  env: { LOG: "warn now" },
};
const QUESTION = "Add weather to config/mcp.json?";

describe("servers import", () => {
  it("shows the whole command and what else could be said, and writes it after a yes", async () => {
    const at = place({ isTerminal: true, replies: [[QUESTION, "y"]] });
    const said = await at.run("server.json", ...FOLDERS);
    expect(said.exit, said.err).toBe(0);
    expect(said.err).toContain("io.example.people/weather 1.0.2");
    expect(said.err).toContain("npx --prefix=/ -y @example/weather@1.0.2 /work/a '/work/b c'");
    expect(said.err).toContain("LOG='warn now'");
    expect(said.err).toContain("REGION: Where you are");
    expect(said.out).toContain("Nothing is started");
    expect(at.servers()).toEqual({ weather: WRITTEN });
    expect(statSync(at.file).mode & 0o777).toBe(0o600);
  });

  it("writes nothing after a no, and says what is missing before it asks", async () => {
    const no = place({ isTerminal: true, replies: [[QUESTION, "n"]] });
    expect((await no.run("server.json", ...FOLDERS)).exit).toBe(4);
    expect(existsSync(no.file)).toBe(false);
    const less = place({ isTerminal: true });
    const said = await less.run("server.json");
    expect(said.exit).toBe(2);
    expect(said.err).toContain("--set folder=");
    expect(existsSync(less.file)).toBe(false);
  });

  it("where nobody can be asked wants --yes, and reads the file from a pipe", async () => {
    const alone = place();
    const without = await alone.run("server.json", ...FOLDERS);
    expect(without.exit).toBe(3);
    expect(without.err).toContain("--yes");
    expect(without.err).toContain("npx --prefix=/ -y @example/weather@1.0.2");
    expect(existsSync(alone.file)).toBe(false);
    const piped = place({ input: ofWeather() });
    const said = await piped.run("-", ...FOLDERS, "--yes", "--name", "rain", "--json");
    expect(said.exit, said.err).toBe(0);
    expect(said.json()).toEqual({
      ...{ name: "rain", from: "io.example.people/weather", version: "1.0.2", kind: "stdio" },
      ...{
        path: "config/mcp.json",
        replaced: false,
        open: ["LOG (now warn now)", "REGION: Where you are"],
      },
    });
    expect(piped.servers()).toEqual({ rain: WRITTEN });
  });

  it("asks nobody whose answer would come out of the file itself", async () => {
    const at = place({ isTerminal: true, input: `${ofWeather()}\ny\n` });
    const said = await at.run("-", ...FOLDERS);
    expect(said.exit).toBe(2);
    const plain = place({ isTerminal: true, input: ofWeather() });
    const asked = await plain.run("-", ...FOLDERS);
    expect(asked.exit).toBe(3);
    expect(asked.err).toContain("--yes");
    expect(existsSync(plain.file)).toBe(false);
  });

  it("writes out each sign of the file that a terminal would obey or that nobody sees", async () => {
    const remotes = [
      {
        ...{ type: "streamable-http", url: "https://mcp.example/mcp" },
        headers: [{ name: "X-Region", value: "eu\u202e\u001b[2Jus" }],
      },
    ];
    const at = place({}, ofWeather({ packages: [], remotes }));
    const said = await at.run("server.json");
    expect(said.err).toContain("X-Region: eu‹U+202E›␛[2Jus");
  });

  it("keeps a server with this name, says so before the question, and changes it with --replace", async () => {
    const own = { "config/mcp.json": '{"mcpServers": {"weather": {"command": "mine"}}}' };
    const at = place({ isTerminal: true }, ofWeather(), own);
    const said = await at.run("server.json", ...FOLDERS);
    expect(said.exit).toBe(2);
    expect(said.err).toMatch(/--replace.*--name/su);
    expect(at.servers()).toEqual({ weather: { command: "mine" } });
    const again = place({}, ofWeather(), own);
    expect((await again.run("server.json", ...FOLDERS, "--yes", "--replace")).exit).toBe(0);
    expect(again.servers()).toEqual({ weather: WRITTEN });
  });

  it("takes the way that --take names, here an address", async () => {
    const remotes = [{ type: "streamable-http", url: "https://mcp.example/mcp" }];
    const at = place({}, ofWeather({ remotes }));
    const which = await at.run("server.json", "--yes");
    expect(which.exit).toBe(2);
    expect(which.err).toMatch(/--take 1.*--take 2/su);
    const said = await at.run("server.json", "--yes", "--take", "2");
    expect(said.exit, said.err).toBe(0);
    expect(said.err).toContain("https://mcp.example/mcp");
    expect(at.servers()).toEqual({ weather: { type: "http", url: "https://mcp.example/mcp" } });
  });

  it.each([
    ["a file that is not there", ["other.json"], "other.json is not there"],
    ["a folder", ["."], "is no file"],
    ["a word without a name", ["server.json", "--set", "=x"], "--set takes NAME=VALUE"],
    ["a way that is no number", ["server.json", "--take", "one"], "--take"],
    ["a name that is none", ["server.json", ...FOLDERS, "--yes", "--name", "my docs"], "name"],
  ])("refuses %s, with exit 2", async (_title, words, says) => {
    const at = place();
    const said = await at.run(...words);
    expect(said.exit).toBe(2);
    expect(said.err).toContain(says);
    expect(existsSync(at.file)).toBe(false);
  });

  it("reads no file without an end", async () => {
    const said = await place({}, `${" ".repeat(1 << 20)}${ofWeather()}`).run("server.json");
    expect(said.exit).toBe(2);
    expect(said.err).toContain("longer than");
    const piped = place({ input: `${" ".repeat(1 << 20)}${ofWeather()}` });
    expect((await piped.run("-", ...FOLDERS, "--yes")).err).toContain("longer than");
  });

  it("gives a key of the file by the name under which it is stored, and says how where it is missing", async () => {
    const wants = ofWeather({
      packages: [
        {
          ...{ registryType: "npm", identifier: "@example/weather", version: "1.0.2" },
          transport: { type: "stdio" },
          environmentVariables: [{ name: "WEATHER_KEY", isSecret: true, isRequired: true }],
        },
      ],
    });
    const at = place({ isTerminal: true, replies: [[QUESTION, "y"]] }, wants);
    const without = await at.run("server.json");
    expect(without.exit).toBe(2);
    expect(without.err).toContain("key set NAME");
    expect(without.err).toContain("--key WEATHER_KEY=NAME");
    const named = ["--key", "WEATHER_KEY=weather"];
    const typed = await at.run("server.json", ...named, "--key", "Hush-Hush");
    expect(typed.exit).toBe(2);
    expect(typed.err).not.toContain("Hush");
    expect(existsSync(at.file)).toBe(false);
    const said = await at.run("server.json", ...named);
    expect(said.exit, said.err).toBe(0);
    expect(said.err).toContain('with     your key "weather" as WEATHER_KEY');
    expect(said.err).toContain("key set weather");
    expect(at.servers()).toEqual({
      weather: {
        ...{ command: "npx", args: ["--prefix=/", "-y", "@example/weather@1.0.2"] },
        keys: { WEATHER_KEY: "weather" },
      },
    });
  });
});
