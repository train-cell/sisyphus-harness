/**
 * `/mcp` in the terminal (plan M8.2): the servers of this project and of the person, and a switch for this conversation. A server that is
 * off is left out of the next task of the conversation, as `--without-server` leaves it out for one run. Nothing here reaches a task that
 * works: what a server offers is not in the terminal yet, and the words say so.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { demoServerIn } from "../support/mcp-stand-in.ts";
import { Workshop } from "../support/workshop.ts";
import { Opened, until } from "./support/desk.ts";

let shop: Workshop;
const open: Opened[] = [];

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
  await closeReplays();
});
afterAll(() => shop.close());

async function opened(): Promise<Opened> {
  await shop.scene([says(text("Ναι."))]);
  demoServerIn(shop.root, shop.at.home);
  const one = new Opened(shop, {});
  open.push(one);
  await one.desk.open(undefined);
  return one;
}

describe("/mcp", () => {
  it("lists the servers of the project, each as a program, and says that nothing is started", async () => {
    const one = await opened();
    await one.desk.submit("/mcp");
    expect(one.lines.join("\n")).toContain("demo  a program  of the project");
    expect(one.lines.join("\n")).toContain("Nothing is started here");
  });

  it("switches a server off for the next tasks of this conversation, and on again", async () => {
    const one = await opened();
    await one.desk.submit("/mcp off demo");
    expect(one.lines.join("\n")).toContain("demo is off for the next tasks of this conversation");
    expect(one.desk.choices.offServers).toEqual(["demo"]);
    await one.desk.submit("/mcp");
    expect(one.lines.join("\n")).toContain("off for the next tasks of this conversation");
    await one.desk.submit("/mcp on demo");
    expect(one.desk.choices.offServers).toEqual([]);
  });

  it("refuses a name that no server of the project or of the person has", async () => {
    const one = await opened();
    await one.desk.submit("/mcp off nobody");
    expect(one.lines.join("\n")).toContain("there is no MCP server named nobody here");
    expect(one.desk.choices.offServers).toEqual([]);
  });

  it("says that what a server offers is not in the terminal yet, instead of doing nothing", async () => {
    const one = await opened();
    await one.desk.submit("/mcp again demo");
    await one.desk.submit("/mcp demo");
    expect(one.lines.join("\n").match(/not in the terminal yet/g)).toHaveLength(2);
  });

  it("leaves a server that is off out of the next task of this conversation", async () => {
    const one = await opened();
    await one.desk.submit("/mcp off demo");
    await one.desk.submit("Read @demo:demo://notes");
    await until(() => one.lines.some((line) => line.includes("off for this run")));
    expect(one.lines.join("\n")).toContain(
      "the server demo is off for this run, as --without-server says",
    );
  });
});
