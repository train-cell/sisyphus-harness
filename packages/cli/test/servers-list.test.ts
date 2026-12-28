/**
 * `servers`: which MCP servers a run of this project would start, and where each one is set up (plan M1.5, §7.2). It reads the same files
 * as a run does, starts nothing, asks nobody, and shows no command and no query of an address. A server that a run would refuse is not
 * listed either.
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
    });
  });

  it("does not list a server whose address holds a key, because a run refuses it too", async () => {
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
    });
    expect(said.out).not.toContain("TOKEN-DO-NOT-SHOW");
  });
});
