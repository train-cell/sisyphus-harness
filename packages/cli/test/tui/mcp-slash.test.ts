/**
 * `/mcp` in the terminal (plan M8.2): the servers of this project and of the person, and a switch for this conversation. A server that is
 * off is left out of the next tasks of the conversation, as `--without-server` leaves it out for one run. While a task works here, its servers
 * can be seen, switched and connected anew. The desk, the kernel and the run are real, the server is a program of the tests, and the model is
 * played.
 */
import { writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { untilNobodyAsks } from "../support/cut-off.ts";
import { type DemoServer, demoServerIn } from "../support/mcp-stand-in.ts";
import { Workshop } from "../support/workshop.ts";
import { Opened, until } from "./support/desk.ts";

let shop: Workshop;
let demo: DemoServer;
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

async function opened(turns: unknown[] = [says(text("Ναι."))]): Promise<Opened> {
  await shop.scene(turns);
  demo = demoServerIn(shop.root, shop.at.home);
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
    expect(one.lines.join("\n")).toContain("demo is off for the tasks of this conversation");
    expect(one.desk.choices.offServers).toEqual(["demo"]);
    await one.desk.submit("/mcp");
    expect(one.lines).toContain("note: demo  a program  of the project  off for this conversation");
    await one.desk.submit("/mcp on demo");
    expect(one.desk.choices.offServers).toEqual([]);
  });

  it("refuses a name that no server of the project or of the person has", async () => {
    const one = await opened();
    await one.desk.submit("/mcp off nobody");
    expect(one.lines.join("\n")).toContain("there is no MCP server named nobody here");
    expect(one.desk.choices.offServers).toEqual([]);
  });

  it("says that a server is seen and connected anew only while a task works, and starts nothing", async () => {
    const one = await opened();
    await one.desk.submit("/mcp again demo");
    await one.desk.submit("/mcp demo");
    expect(one.lines.join("\n").match(/none works in this window now/g)).toHaveLength(2);
    expect(demo.methods()).toEqual([]);
  });

  it.each(["/mcp off", "/mcp again", "/mcp off demo now", "/mcp demo now"])(
    "says how it is used for %s, and changes nothing",
    async (typed) => {
      const one = await opened();
      await one.desk.submit(typed);
      expect(one.lines.join("\n")).toContain("/mcp lists them. /mcp NAME shows");
      expect(one.desk.choices.offServers).toEqual([]);
    },
  );

  it.each([
    ["en_US.UTF-8", "npx looks into the project first", "--prefix=/ right behind npx"],
    ["el_GR.UTF-8", "Το npx κοιτά πρώτα μέσα στο έργο", "--prefix=/ αμέσως μετά το npx"],
  ])("says of one that starts with npx whose files decide, in %s", async (LANG, who, what) => {
    await shop.scene([says(text("Ναι."))]);
    const one = new Opened(shop, { env: { LANG } });
    open.push(one);
    await one.desk.open(undefined);
    const mcpServers = {
      docs: { command: "npx", args: ["-y", "docs-server"] },
      shut: { command: "npx", args: ["--prefix=/", "-y", "docs-server"] },
    };
    writeFileSync(shop.inProject(".mcp.json"), JSON.stringify({ mcpServers }));
    await one.desk.submit("/mcp");
    const said = one.lines.join("\n");
    expect(said.split(who)).toHaveLength(2);
    expect(said).toContain(what);
    expect(said).not.toContain("docs-server");
    await one.desk.submit("/mcp docs");
    expect(one.lines.join("\n").split(who)).toHaveLength(3);
  });

  it("says why a server of a file does not start", async () => {
    const one = await opened();
    const mcpServers = { web: { type: "http", url: "http://docs.example/mcp" } };
    writeFileSync(shop.inProject(".mcp.json"), JSON.stringify({ mcpServers }));
    await one.desk.submit("/mcp");
    expect(one.lines.join("\n")).toContain("note: .mcp.json (web): ");
  });

  it("leaves a server that is off out of the next task of this conversation", async () => {
    const one = await opened();
    await one.desk.submit("/mcp off demo");
    await one.desk.submit("Read @demo:demo://notes");
    await until(() => one.lines.some((line) => line.includes("off for this run")));
    expect(one.lines.join("\n")).toContain("the server demo is off for this run, as you have said");
  });

  it("leaves it out of a message that has waited, too", async () => {
    const one = await opened([says(text("Ένα.")), says(text("Δύο."))]);
    await one.desk.submit("/mcp off demo");
    await one.desk.submit("Πρώτα αυτό");
    await one.desk.queue("Μετά αυτό");
    await until(() => one.lines.includes("text: Δύο."));
    expect(one.lines.filter((line) => line.includes("the server demo is off"))).toHaveLength(2);
    expect(one.asked).toEqual([]);
    expect(demo.methods()).toEqual([]);
  });
});

describe("/mcp while a task works here", () => {
  /** A task whose model says nothing until `goesOn`. The person has said yes to the start of the server. */
  async function atWork(env: Record<string, string> = {}) {
    const { promise: held, resolve: goesOn } = Promise.withResolvers<void>();
    const sleep = async (_ms: number, asked?: AbortSignal) => {
      await Promise.race([held, untilNobodyAsks(0, asked)]);
    };
    await shop.scene([says(text("Ένα.", 1)), says(text("Δύο."))], { sleep });
    demo = demoServerIn(shop.root, shop.at.home);
    const one = new Opened(shop, { env });
    open.push(one);
    await one.desk.open(undefined);
    const task = one.desk.submit("Δούλεψε");
    expect(await one.asks()).toContain("Start the MCP server demo");
    one.answers(true);
    await until(() => stateOf(one) === "ready");
    return { one, task, goesOn };
  }
  const stateOf = (one: Opened) => one.desk.task?.servers?.status()[0]?.state;
  const starts = () => demo.methods().filter((method) => method === "started").length;

  it("shows what a server offers, as the person would write it", async () => {
    const { one, task, goesOn } = await atWork();
    await one.desk.submit("/mcp");
    expect(one.lines).toContain("note: demo  a program  of the project  ready");
    expect(one.lines.join("\n")).not.toContain("Nothing is started here");
    await one.desk.submit("/mcp demo");
    const { title, text: said } = one.of("page").at(-1) ?? {};
    expect(title).toBe("demo");
    expect(said).toContain("mcp__demo__echo");
    expect(said).toContain("\n/demo:review: Asks for a review.");
    expect(said).toContain("\n@demo:demo://notes notes (text/plain)");
    goesOn();
    await task;
    expect(one.of("receipt").at(-1)?.receipt.terminal_state).toBe("succeeded");
    // With its task the server is gone.
    await one.desk.submit("/mcp demo");
    expect(one.lines.at(-1)).toContain("none works in this window now");
  });

  it("switches a server off at once, and on again with one more question", async () => {
    const { one, task, goesOn } = await atWork();
    await one.desk.submit("/mcp off demo");
    expect(stateOf(one)).toBe("off");
    expect(one.desk.task?.servers?.status()[0]?.tools).toEqual([]);
    expect(one.lines.at(-1)).toBe("note: demo is off for the tasks of this conversation");
    const isOn = one.desk.submit("/mcp on demo");
    expect(await one.asks()).toContain("Start the MCP server demo");
    one.answers(true);
    await isOn;
    expect(stateOf(one)).toBe("ready");
    expect(starts()).toBe(2);
    expect(one.desk.choices.offServers).toEqual([]);
    goesOn();
    await task;
  });

  it("connects anew, and says it when the person says no", async () => {
    const { one, task, goesOn } = await atWork();
    const isAgain = one.desk.submit("/mcp again demo");
    expect(await one.asks()).toContain("Start the MCP server demo again");
    one.answers(true);
    await isAgain;
    expect(one.lines.join("\n")).toContain("demo is connected anew");
    expect(starts()).toBe(2);
    const isRefused = one.desk.submit("/mcp again demo");
    await one.asks();
    one.answers(false);
    await isRefused;
    expect(one.lines.filter((line) => line.includes("connected anew"))).toHaveLength(1);
    expect(stateOf(one)).toBe("failed");
    expect(starts()).toBe(2);
    // The task goes on without it.
    goesOn();
    await task;
    expect(one.of("receipt").at(-1)?.receipt.terminal_state).toBe("succeeded");
  });

  it("speaks Greek to a person who does", async () => {
    const { one, task, goesOn } = await atWork({ LC_ALL: "el_GR.UTF-8" });
    await one.desk.submit("/mcp");
    expect(one.lines).toContain("note: demo  πρόγραμμα  του έργου  έτοιμος");
    await one.desk.submit("/mcp demo");
    expect(one.of("page").at(-1)?.text).toMatch(
      /εργαλεία: .*mcp__demo__echo[\s\S]*Αυτά τα ξεκινάτε/,
    );
    goesOn();
    await task;
  });
});
