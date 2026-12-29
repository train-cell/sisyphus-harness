/** `sandbox`: which programs of this computer the commands of a run find (plan Appendix B, §7.7). */
import { chmodSync, mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { inTurn } from "../src/in-turn.ts";
import { readSandbox, SANDBOX_FILE, writeSandbox } from "../src/work/sandbox-file.ts";
import type { Around } from "./support/terminal.ts";
import { Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
let tools: string;

beforeAll(async () => {
  shop = await Workshop.open();
  tools = join(realpathSync(join(shop.at.home, "..")), "εργαλεία");
  mkdirSync(join(tools, "bin"), { recursive: true });
  writeFileSync(join(tools, "bin", "greet"), "#!/bin/sh\necho καλημέρα\n");
  chmodSync(join(tools, "bin", "greet"), 0o755);
});
afterEach(closeReplays);
afterAll(() => shop.close());

const SYSTEM = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
const seen = async () => (await shop.cli(["sandbox", "--json"])).json();
const path = () => ({ PATH: `${join(tools, "bin")}:/usr/bin:relative/bin:/not/there/bin` });
const env = () => ({ ...shop.env, ...path() });

/** A run that changes a file, so that its check is needed, and somebody who says yes to the check. */
async function checkWith(command: string) {
  await shop.scene([writes("β.txt", "x"), says(text("Έτοιμο."))]);
  return shop.cli(["run", "Γράψε", "-m", "accept-edits", "--check", command], {
    isTerminal: true,
    replies: [["Allow this once?", "y"]],
  });
}

it("opens the PATH of the terminal after a yes, and then a command of a run finds the program", async () => {
  expect(await seen()).toEqual({ tools: [], path: SYSTEM });
  const missing = await checkWith("greet");
  expect([missing.exit, missing.out]).toEqual([1, expect.stringContaining("was not found")]);

  const alone = await shop.cli(["sandbox", "open"], { env: env() });
  expect([alone.exit, alone.err]).toEqual([3, expect.stringContaining(join(tools, "bin"))]);
  expect(alone.err).not.toContain("not/there");
  const answered = (line: string): Around => ({
    env: env(),
    isTerminal: true,
    replies: [["Open them?", line]],
  });
  const no = await shop.cli(["sandbox", "open"], answered(""));
  expect([no.exit, await seen()]).toEqual([3, { tools: [], path: SYSTEM }]);
  const yes = await shop.cli(["sandbox", "open"], answered("ναι"));
  expect(yes.exit).toBe(0);
  const bin = join(tools, "bin");
  expect(await seen()).toEqual({ tools: [bin], path: [bin, ...SYSTEM] });
  expect(statSync(join(shop.at.home, "config", "sandbox.json")).mode & 0o777).toBe(0o600);
  const again = await shop.cli(["sandbox", "open"], { env: env() });
  expect([again.exit, again.out]).toEqual([0, expect.stringContaining("Nothing new.")]);

  const found = await checkWith("greet");
  expect([found.exit, found.err]).toEqual([0, expect.any(String)]);

  expect((await shop.cli(["sandbox", "close", tools])).exit).toBe(0);
  expect(await seen()).toEqual({ tools: [], path: SYSTEM });
});

it("opens a named folder for reading, and keeps what somebody has written by hand", async () => {
  const file = join(shop.at.home, "config", "sandbox.json");
  writeFileSync(file, JSON.stringify({ environment: { LANG: "el_GR.UTF-8" } }), { mode: 0o600 });
  const done = await shop.cli(["sandbox", "open", "εργαλεία", "--yes"], { cwd: join(tools, "..") });
  expect(done.exit).toBe(0);
  expect(await seen()).toEqual({
    environment: { LANG: "el_GR.UTF-8" },
    tools: [tools],
    path: SYSTEM,
  });
});

it("leaves out the programs of a project, because a run could write them", async () => {
  await shop.scene([says(text("."))]);
  const bin = shop.inProject("bin");
  mkdirSync(bin);
  const done = await shop.cli(["sandbox", "open", "--yes"], {
    env: { ...shop.env, PATH: `${bin}:${shop.inProject("node_modules/.bin")}` },
  });
  expect(done.out).toContain("Nothing new.");
});

it("says in doctor which programs a command does not find", async () => {
  writeFileSync(join(tools, "bin", "cargo"), "#!/bin/sh\n");
  const done = await shop.cli(["doctor", "--json"], { env: env() });
  const { checks } = done.json() as { checks: { id: string; state: string; says: string }[] };
  expect(checks.find(({ id }) => id === "programs")).toMatchObject({
    state: "limited",
    says: "commands of a run do not find cargo, which this terminal finds",
  });
});

it("keeps both folders when two opens of the sandbox file run at the same moment", async () => {
  const one = join(tools, "..", "ένα");
  const two = join(tools, "..", "δύο");
  mkdirSync(one, { recursive: true });
  mkdirSync(two, { recursive: true });
  const cwd = join(tools, "..");
  const [first, second] = await Promise.all([
    shop.cli(["sandbox", "open", "ένα", "--yes"], { cwd }),
    shop.cli(["sandbox", "open", "δύο", "--yes"], { cwd }),
  ]);
  expect([first.exit, second.exit]).toEqual([0, 0]);
  const { tools: opened } = (await seen()) as { tools: string[] };
  expect(opened).toEqual(expect.arrayContaining([realpathSync(one), realpathSync(two)]));
});

it("closes a folder only when an open that has begun is written, so neither of them is lost", async () => {
  const cwd = join(tools, "..");
  const [old, fresh] = ["παλιό", "νέο"].map((name) => join(cwd, name)) as [string, string];
  for (const folder of [old, fresh]) mkdirSync(folder, { recursive: true });
  expect((await shop.cli(["sandbox", "open", "παλιό", "--yes"], { cwd })).exit).toBe(0);
  const kernel = { system: async () => shop.at.system };
  const { closing, isEarly } = await inTurn(kernel, SANDBOX_FILE, async () => {
    const before = await readSandbox(shop.at.home);
    const closing = shop.cli(["sandbox", "close", "παλιό"], { cwd });
    // As long as somebody has the turn, the close says nothing. A second is enough for one that does not wait.
    const isEarly = await Promise.race([closing.then(() => true), pause(1_000).then(() => false)]);
    await writeSandbox(shop.at.home, {
      ...before,
      tools: [...before.tools, realpathSync(fresh)],
    });
    return { closing, isEarly };
  });
  expect((await closing).exit).toBe(0);
  expect(isEarly).toBe(false);
  const { tools: opened } = (await seen()) as { tools: string[] };
  expect(opened).toContain(realpathSync(fresh));
  expect(opened).not.toContain(realpathSync(old));
});

it.each([
  [["open", "nothing-here"], "is no folder"],
  [["close"], "say which FOLDER"],
])("refuses %j", async (words, why) => {
  const done = await shop.cli(["sandbox", ...words]);
  expect([done.exit, done.err]).toEqual([2, expect.stringContaining(why)]);
});
