/**
 * A folder that has things that act (plan §6.1, Ring 2B): the MCP servers that a project names and the test command that it has. The first
 * run in such a folder with a person at the terminal asks once and says what it is: yes, for these exact files, or no. A change of one of
 * those files asks again. A run without a person works without them and says so. The real program, kernel and played model; the answer of
 * the person is given by the terminal stand-in.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { flat } from "./support/team.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const END = says(text("Έτοιμο."));
const RUN = ["run", "Κοίτα", "--mode", "accept-edits"];
/** No check of the project: the default effort does not add the tests, and a program of this test environment is not there. */
const TERMINAL = [...RUN, "--check", "true"];
/** Part of the question on the screen. The terminal stand-in answers it. */
const ASKED = "for these exact files";
const MCP = JSON.stringify({ mcpServers: { docs: { command: "/usr/bin/true", args: ["-l"] } } });
const PACKAGE = JSON.stringify({ name: "proj", scripts: { test: "echo tested" } });

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const record = () => join(shop.at.home, "config", "folders.json");
interface Saved {
  readonly version: number;
  readonly folders: readonly {
    readonly root: string;
    readonly answer: "yes" | "no";
    readonly files: Readonly<Record<string, string>>;
  }[];
}
/** The record of the folder of this test: the answers of the other tests stay in the same home. */
const mine = () =>
  (JSON.parse(readFileSync(record(), "utf8")) as Saved).folders.find(
    (one) => one.root === shop.root,
  );
const times = (all: string, part: string) => all.split(part).length - 1;

/** A new project with these files, in place of the project of the test before. */
async function projectWith(files: Readonly<Record<string, string>>) {
  await shop.scene([END]);
  for (const [name, words] of Object.entries(files)) writeFileSync(shop.inProject(name), words);
}

/** The person at the terminal gives `answer` to the question. Nothing else is typed. */
const person = (answer: string) => ({
  isTerminal: true,
  columns: 200,
  replies: [[ASKED, answer]] as [string, string][],
});

it("with nobody here, the things that act are not used, the run says so, and nothing is written", async () => {
  await projectWith({ ".mcp.json": MCP, "package.json": PACKAGE });
  const ran = await shop.cli(RUN);
  expect(ran.exit, flat(ran)).toBe(0);
  expect(flat(ran)).toContain("nobody is here");
  expect(flat(ran)).not.toContain(ASKED);
  expect(existsSync(record())).toBe(false);
});

it("at a terminal it asks once, shows the script that runs, and a yes counts for these exact files", async () => {
  await projectWith({ "package.json": PACKAGE });
  const asked = await shop.cli(TERMINAL, person("y"));
  expect(asked.exit, flat(asked)).toBe(0);
  expect(times(asked.screen, ASKED), asked.screen).toBe(1);
  expect(asked.screen).toContain("echo tested");
  expect(mine()).toMatchObject({ root: shop.root, answer: "yes" });
  expect(mine()?.files).toEqual({ "package.json": sha(PACKAGE) });
  // The next run in the same folder with the same file does not ask again, and says that it uses the yes.
  await shop.modelSays([END]);
  const again = await shop.cli(TERMINAL, person("n"));
  expect(again.screen).not.toContain(ASKED);
  expect(flat(again)).toContain("used, because you said yes");
});

it("a change of one of these files asks again, and a no is kept the same way", async () => {
  await projectWith({ ".mcp.json": MCP, "package.json": PACKAGE });
  const first = await shop.cli(TERMINAL, person("n"));
  expect(times(first.screen, ASKED), first.screen).toBe(1);
  // The question shows what acts: the program of the server, and the script of the tests.
  expect(first.screen).toContain("/usr/bin/true");
  expect(first.screen).toContain("echo tested");
  expect(mine()).toMatchObject({ answer: "no" });
  expect(mine()?.files).toEqual({ ".mcp.json": sha(MCP), "package.json": sha(PACKAGE) });
  // A no keeps the server out of the run: nobody is asked to start it.
  expect(first.screen).not.toContain("Start the MCP server");
  const changed = `${PACKAGE.slice(0, -1)},"x":1}`;
  writeFileSync(shop.inProject("package.json"), changed);
  await shop.modelSays([END]);
  const asked = await shop.cli(TERMINAL, person("n"));
  expect(times(asked.screen, ASKED), asked.screen).toBe(1);
  expect(mine()?.files["package.json"]).toBe(sha(changed));
  await shop.modelSays([END]);
  const kept = await shop.cli(TERMINAL);
  expect(kept.exit, flat(kept)).toBe(0);
  expect(flat(kept)).toContain("you said no");
  expect(kept.screen).not.toContain(ASKED);
  expect(kept.screen).not.toContain("Start the MCP server");
});

it("folders lists the records and withdraw takes one back, so that the next run asks again", async () => {
  await projectWith({ "package.json": PACKAGE });
  await shop.cli(TERMINAL, person("y"));
  await shop.modelSays([END]);
  const listed = await shop.cli(["folders", "--json"]);
  expect(listed.exit, flat(listed)).toBe(0);
  expect(listed.json()).toMatchObject({
    folders: expect.arrayContaining([expect.objectContaining({ root: shop.root, answer: "yes" })]),
  });
  const gone = await shop.cli(["folders", "withdraw", shop.root]);
  expect(gone.exit, flat(gone)).toBe(0);
  expect(mine()).toBeUndefined();
  await shop.modelSays([END]);
  const asked = await shop.cli(TERMINAL, person("y"));
  expect(times(asked.screen, ASKED), asked.screen).toBe(1);
});

it("a damaged record decides nothing, so the folder is asked again and the answer is written anew", async () => {
  await projectWith({ "package.json": PACKAGE });
  await shop.cli(TERMINAL, person("y"));
  writeFileSync(record(), "{ nope");
  await shop.modelSays([END]);
  const asked = await shop.cli(TERMINAL, person("n"));
  expect(times(asked.screen, ASKED), asked.screen).toBe(1);
  expect(mine()).toMatchObject({ root: shop.root, answer: "no" });
});
