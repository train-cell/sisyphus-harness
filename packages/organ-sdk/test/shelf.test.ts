/**
 * Plugins in a kernel that already runs (plan §12): one is loaded without a restart, a session keeps the versions that it began with, and
 * a right that is withdrawn is gone at once, in every session.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { KernelHome } from "../../runtime/test/support/kernel-run.ts";
import { loadSource, type PluginEnd, PluginShelf } from "../src/index.ts";
import { removeFolders, writeFile, writePlugin } from "./support/folder.ts";
import { closeKernel, openKernel, projectFolder } from "./support/kernel.ts";

let at: KernelHome;
beforeAll(async () => {
  at = await openKernel();
}, 120_000);
afterAll(async () => {
  await closeKernel(at);
  removeFolders();
}, 120_000);

const WAIT = 180_000;
const LONG = 60_000;
/** Longer than a test may take: what ends such a program is never its own limit. */
const FOREVER = 600_000;
const ID = "demo-tools";
const EXEC = { permission: "process_exec", scopes: ["entry.mjs"] };
const WRITE = { permission: "fs_write", scopes: ["."] };

const shelf = () =>
  new PluginShelf({ client: at.system, appHome: at.home, place: projectFolder() });

/** The folder of a plugin that answers with its version. With `stay` it writes its process ID and waits until something ends it. */
function plugin(version: string, permissions: readonly object[] = [EXEC], root = projectFolder()) {
  const entry = `import { writeFileSync } from "node:fs";
export async function run({ stay }) {
  if (stay) {
    writeFileSync(stay, String(process.pid));
    await new Promise(() => setInterval(() => {}, 1000));
  }
  return "${version}";
}
`;
  return writePlugin(
    root,
    { "entry.mjs": entry },
    { organ_id: ID, kind: "toolpack", ring: "ring_2b", version, permissions },
  );
}

const said = ({ answer }: PluginEnd) => (answer.ok ? answer.answer : answer.code);

/** The process ID that a program has written into its folder, once it runs. */
async function pidIn(place: string): Promise<number> {
  await expect
    .poll(() => existsSync(place) && readFileSync(place, "utf8") !== "", { timeout: LONG })
    .toBe(true);
  return Number(readFileSync(place, "utf8"));
}

async function codeOf(action: Promise<unknown>): Promise<string | undefined> {
  try {
    await action;
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

describe("plugins in a kernel that runs", () => {
  it(
    "one is loaded without a restart, and a session keeps the version that it began with",
    async () => {
      const plugins = shelf();
      const before = plugins.session();
      const folder = plugin("0.1.0");
      plugins.load(loadSource(folder));
      const first = plugins.session();
      expect(said(await first.call(ID, {}, LONG))).toBe("0.1.0");

      // The writer goes on in the same folder. What was loaded is a copy, so nothing that runs changes under it.
      plugin("0.2.0", [EXEC], folder);
      expect(said(await first.call(ID, {}, LONG))).toBe("0.1.0");
      plugins.load(loadSource(folder));
      const second = plugins.session();
      expect(said(await second.call(ID, {}, LONG))).toBe("0.2.0");
      expect(said(await first.call(ID, {}, LONG))).toBe("0.1.0");
      expect(await codeOf(before.call(ID, {}, LONG))).toBe("ERR_NOT_LOADED");

      plugins.unload(ID);
      expect(await codeOf(plugins.session().call(ID, {}, LONG))).toBe("ERR_NOT_LOADED");
      expect(said(await second.call(ID, {}, LONG))).toBe("0.2.0");
      for (const one of [before, first, second]) await one.close();
    },
    WAIT,
  );

  it(
    "a right that is withdrawn ends what runs with it in every session, and no later session has it",
    async () => {
      const plugins = shelf();
      plugins.load(loadSource(plugin("0.1.0", [EXEC, WRITE])));
      const [running, idle] = [plugins.session(), plugins.session()];
      const going = codeOf(running.call(ID, { stay: "pid.txt" }, FOREVER));
      const pid = await pidIn(join(running.folderOf(ID), "pid.txt"));

      await plugins.withdraw(ID, "fs_write");
      expect(() => process.kill(pid, 0)).toThrow("ESRCH");
      expect(await going).toBe("ERR_RIGHT_WITHDRAWN");
      expect(await codeOf(running.call(ID, {}, LONG))).toBe("ERR_RIGHT_WITHDRAWN");
      // One that had not started it yet, and one that begins now, run it without the right.
      for (const session of [idle, plugins.session()]) {
        expect(said(await session.call(ID, {}, LONG))).toBe("0.1.0");
        expect(said(await session.call(ID, { stay: "again.txt" }, LONG))).toBe("ERR_ACCESS_DENIED");
        await session.close();
      }
      await plugins.withdraw(ID, "process_exec");
      expect(await codeOf(plugins.session().call(ID, {}, LONG))).toBe("ERR_RIGHT_NOT_DECLARED");
      await running.close();
    },
    WAIT,
  );

  it(
    "a right that is withdrawn does not come back with a new version, but only when it is given back",
    async () => {
      const plugins = shelf();
      plugins.load(loadSource(plugin("0.1.0", [EXEC, WRITE])));
      await plugins.withdraw(ID, "fs_write");
      plugins.load(loadSource(plugin("0.2.0", [EXEC, WRITE])));
      const without = plugins.session();
      expect(said(await without.call(ID, {}, LONG))).toBe("0.2.0");
      expect(said(await without.call(ID, { stay: "pid.txt" }, LONG))).toBe("ERR_ACCESS_DENIED");
      // Taking it off the shelf and putting it there again is no way around it either.
      plugins.unload(ID);
      plugins.load(loadSource(plugin("0.3.0", [EXEC, WRITE])));
      const later = plugins.session();
      expect(said(await later.call(ID, { stay: "pid.txt" }, LONG))).toBe("ERR_ACCESS_DENIED");

      plugins.giveBack(ID, "fs_write");
      const again = plugins.session();
      const going = codeOf(again.call(ID, { stay: "pid.txt" }, FOREVER));
      expect(await pidIn(join(again.folderOf(ID), "pid.txt"))).toBeGreaterThan(0);
      // A session that began without the right goes on without it.
      expect(said(await later.call(ID, { stay: "pid.txt" }, LONG))).toBe("ERR_ACCESS_DENIED");
      for (const one of [without, later, again]) await one.close();
      expect(await going).toBe("ERR_SESSION_CLOSED");
    },
    WAIT,
  );

  it(
    "a session that closes ends what it runs, and takes nothing from another one",
    async () => {
      const plugins = shelf();
      plugins.load(loadSource(plugin("0.1.0", [EXEC, WRITE])));
      const other = plugins.session();
      // A call that its caller can stop, and one that nobody can. Each has a session of its own, because the kernel ends a run as a whole.
      for (const signal of [new AbortController().signal, undefined]) {
        const one = plugins.session();
        const going = codeOf(one.call(ID, { stay: "pid.txt" }, FOREVER, signal));
        const pid = await pidIn(join(one.folderOf(ID), "pid.txt"));
        await one.close();
        expect(() => process.kill(pid, 0)).toThrow("ESRCH");
        expect(await going).toBe("ERR_SESSION_CLOSED");
        expect(await codeOf(one.call(ID, {}, LONG))).toBe("ERR_SESSION_CLOSED");
      }
      expect(said(await other.call(ID, {}, LONG))).toBe("0.1.0");
      await other.close();
    },
    WAIT,
  );

  it(
    "a caller can stop its call, and the plugin can be called again",
    async () => {
      const plugins = shelf();
      plugins.load(loadSource(plugin("0.1.0", [EXEC, WRITE])));
      const session = plugins.session();
      const mine = new AbortController();
      const going = session.call(ID, { stay: "pid.txt" }, FOREVER, mine.signal);
      const pid = await pidIn(join(session.folderOf(ID), "pid.txt"));
      mine.abort();
      expect(said(await going)).toBe("ERR_NO_ANSWER");
      expect(() => process.kill(pid, 0)).toThrow("ESRCH");
      expect(said(await session.call(ID, {}, LONG))).toBe("0.1.0");
      await session.close();
    },
    WAIT,
  );

  it(
    "a plugin that is damaged after it was read is loaded as it was read",
    async () => {
      const plugins = shelf();
      const folder = plugin("0.1.0");
      const read = loadSource(folder);
      writeFile(folder, "entry.mjs", "export async function run() { return 'changed'; }\n");
      plugins.load(read);
      const session = plugins.session();
      expect(said(await session.call(ID, {}, LONG))).toBe("0.1.0");
      await session.close();
    },
    WAIT,
  );
});
