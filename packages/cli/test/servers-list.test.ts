/**
 * `servers`: which MCP servers a run of this project would start, and where each one is set up (plan M1.5, §7.2). It reads the same files
 * as a run does, starts nothing, asks nobody, and shows no command and no query of an address. A server that a run would refuse is no
 * server of the list, and the reason stands beside it.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { says, text } from "../../runtime/test/support/replay.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
});
afterAll(() => shop.close());

const ownFile = () => join(shop.at.home, "config", "mcp.json");

describe("servers", () => {
  it("says so when no server is set up, and starts nothing", async () => {
    const said = await shop.cli(["servers"], { cwd: shop.root });
    expect(said.exit).toBe(0);
    expect(said.out).toContain("No MCP server is set up");
  });

  it("names the servers of the project, as programs, and shows no command", async () => {
    writeFileSync(
      shop.inProject(".mcp.json"),
      JSON.stringify({ mcpServers: { docs: { command: "docs-program", args: ["--port", "3"] } } }),
    );
    const said = await shop.cli(["servers", "--json"], { cwd: shop.root });
    expect(said.exit).toBe(0);
    expect(said.json()).toMatchObject({
      servers: [{ name: "docs", kind: "program", where: "of the project" }],
    });
    expect(said.out).not.toContain("docs-program");
  });

  it("names your own servers by their origin, and yours hide the project's with the same name", async () => {
    mkdirSync(join(shop.at.home, "config"), { recursive: true });
    // Something else of the project that is left out. It is no matter of the servers.
    mkdirSync(shop.inProject(".claude/commands"), { recursive: true });
    writeFileSync(shop.inProject(".claude/commands/empty.md"), "");
    writeFileSync(
      ownFile(),
      JSON.stringify({
        mcpServers: {
          web: { type: "http", url: "https://docs.example/mcp?lang=el" },
          docs: { type: "http", url: "https://mine.example/mcp" },
        },
      }),
    );
    const said = await shop.cli(["servers"], { cwd: shop.root });
    expect(said.exit).toBe(0);
    expect(said.out).toContain("https://docs.example");
    expect(said.out).not.toContain("lang=el");
    expect(said.out).not.toContain("mine.example/mcp");
    const listed = (await shop.cli(["servers", "--json"], { cwd: shop.root })).json();
    expect(listed).toEqual({
      servers: [
        { name: "web", kind: "address", where: "your own", origin: "https://docs.example" },
        { name: "docs", kind: "address", where: "your own", origin: "https://mine.example" },
      ],
      notes: [],
    });
  });

  it("does not list a server whose address holds a key, because a run refuses it too, and says why", async () => {
    writeFileSync(
      ownFile(),
      JSON.stringify({
        mcpServers: {
          web: { type: "http", url: "https://docs.example/mcp?token=TOKEN-DO-NOT-SHOW" },
        },
      }),
    );
    const said = await shop.cli(["servers", "--json"], { cwd: shop.root });
    expect(said.exit).toBe(0);
    expect(said.json()).toEqual({
      servers: [{ name: "docs", kind: "program", where: "of the project" }],
      notes: [expect.stringMatching(/^config\/mcp\.json \(web\): .*credential/)],
    });
    expect(`${said.out}${said.err}`).not.toContain("TOKEN-DO-NOT-SHOW");
    const read = await shop.cli(["servers"], { cwd: shop.root });
    expect(read.err).toContain("! config/mcp.json (web): ");
  });

  it("says which file cannot be read, and nothing of what stands in it", async () => {
    writeFileSync(ownFile(), "{ mcpServers: my own words");
    const said = await shop.cli(["servers"], { cwd: shop.root });
    expect(said.exit).toBe(0);
    expect(said.err).toContain("config/mcp.json: it is no JSON that can be read");
    expect(said.err).not.toContain("my own words");
  });

  it("says of one that starts with npx that files of the project can decide which program it is, and shows no command", async () => {
    const npx = (...args: string[]) => ({ command: "npx", args });
    const mine = { rain: npx("-y", "rain-server"), snow: npx("--prefix=/", "-y", "snow-server") };
    writeFileSync(ownFile(), JSON.stringify({ mcpServers: mine }));
    const theirs = { wind: { command: "/usr/bin/env", args: ["npm", "exec", "wind-server"] } };
    writeFileSync(shop.inProject(".mcp.json"), JSON.stringify({ mcpServers: theirs }));
    const said = await shop.cli(["servers"], { cwd: shop.root, columns: 400 });
    expect(said.exit).toBe(0);
    const [rain, ofRain, snow, wind, ofWind] = said.out.split("\n");
    expect(rain).toMatch(/^rain {2}a program/u);
    expect(ofRain).toMatch(/npx looks into the project first.*--prefix=\/ right behind npx/u);
    expect(snow).toMatch(/^snow {2}a program/u);
    expect(wind).toMatch(/^wind {2}a program/u);
    expect(ofWind).toMatch(/npm exec looks into the project first.*right behind npm /u);
    expect(said.out).not.toContain("-server");
    const listed = (await shop.cli(["servers", "--json"], { cwd: shop.root })).json();
    expect(listed).toEqual({
      servers: [
        { name: "rain", kind: "program", where: "your own", looks_into_project: "npx" },
        { name: "snow", kind: "program", where: "your own" },
        { name: "wind", kind: "program", where: "of the project", looks_into_project: "npm" },
      ],
      notes: [],
    });
  });
});
