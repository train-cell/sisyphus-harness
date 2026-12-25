/** A plugin runs in the real kernel's sandbox, with its host, with the files that it was loaded with and the rights that it declares. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { systemNode } from "@harness/hooks";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { KernelHome } from "../../runtime/test/support/kernel-run.ts";
import { answerOf, commandWords, loadSource, modeOf, OrganError, PluginRun } from "../src/index.ts";
import { removeFolders, writePlugin } from "./support/folder.ts";
import { closeKernel, openKernel, projectFolder } from "./support/kernel.ts";

let at: KernelHome;
beforeAll(async () => {
  at = await openKernel();
}, 120_000);
afterAll(async () => {
  await closeKernel(at);
  removeFolders();
}, 120_000);

const WAIT = 120_000;
const LONG = 60_000;
/** Longer than a test may take: what ends such a program is never its own limit. */
const FOREVER = 600_000;
const EXEC = { permission: "process_exec", scopes: ["entry.mjs"] };
const WRITE = { permission: "fs_write", scopes: ["."] };

/** A plugin in a project folder of its own, and a run for it. */
async function started(
  entry: string,
  permissions: readonly object[] = [EXEC],
  files: Record<string, string> = {},
) {
  const root = projectFolder();
  writePlugin(
    root,
    { "entry.mjs": entry, ...files },
    { kind: "toolpack", ring: "ring_2b", permissions },
  );
  const plugin = loadSource(root);
  const goal = "Τρέξε τον έλεγχο του πρόσθετου";
  const run = await PluginRun.open({ client: at.system, appHome: at.home, plugin, goal });
  return { plugin, run, root };
}

/** The refusal code of something that is started. */
async function codeOf(action: Promise<unknown>): Promise<string | undefined> {
  try {
    await action;
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

describe("sandbox", () => {
  it(
    "a plugin answers through the real sandbox, and its answer is the last line",
    async () => {
      const { run } = await started(
        "export async function run(input) { console.log('ένα'); return { greeting: 'Γεια ' + input.name, size: 2 }; }\n",
      );
      const { answer, end } = await run.call({ name: "κόσμε" }, LONG);
      expect(end).toMatchObject({ end: "exited", code: 0 });
      expect(answer).toEqual({ ok: true, answer: { greeting: "Γεια κόσμε", size: 2 } });
      run.close();
    },
    WAIT,
  );

  it(
    "a file that changed after the plugin was loaded is refused, and the entry does not run",
    async () => {
      const { run, root } = await started("export async function run() { return 'ran'; }\n");
      writeFileSync(join(root, "entry.mjs"), "export async function run() { return 'changed'; }\n");
      const { answer } = await run.call({}, LONG);
      expect(answer).toEqual({ ok: false, code: "ERR_DIGEST", message: expect.any(String) });
      run.close();
    },
    WAIT,
  );

  it(
    "a plugin that throws gives its code and its message, and the run ends",
    async () => {
      const { run } = await started(
        "export async function run() { const e = new Error('κάτι πήγε στραβά'); e.code = 'ERR_WANTED'; throw e; }\n",
      );
      const { answer } = await run.call({}, LONG);
      expect(answer).toEqual({ ok: false, code: "ERR_WANTED", message: "κάτι πήγε στραβά" });
      run.close();
    },
    WAIT,
  );

  it(
    "a plugin that prints no answer, crashes after one or is stopped is a failure, not a success",
    async () => {
      const said = 'process.stdout.write(\'{"ok":true,"answer":1}\\n\')';
      const { run } = await started(
        `export async function run({ how }) {
  if (how === "talks") { console.log("δεν είμαι απάντηση"); process.exit(0); }
  await new Promise((done) => ${said.slice(0, -1)}, done));
  if (how === "crashes") process.exit(3);
  for (;;) {}
}
`,
      );
      const code = async (how: string, limit: number) => {
        const { answer } = await run.call({ how }, limit);
        return answer.ok ? "an answer" : answer.code;
      };
      expect(await code("talks", LONG)).toBe("ERR_NO_ANSWER");
      expect(await code("crashes", LONG)).toBe("ERR_NO_ANSWER");
      expect(await code("hangs", 5_000)).toBe("ERR_NO_END");
      run.close();
    },
    WAIT,
  );

  it(
    "a command that no rule names is refused by the kernel before it starts",
    async () => {
      const { run } = await started(
        "export async function run() { return 1; }\n",
        [{ permission: "process_exec", scopes: ["."] }],
        { "other.mjs": "export async function run() { return 2; }\n" },
      );
      // The plugin may start both of its programs, and the rules of this run name the entry only.
      expect(await codeOf(run.call({}, LONG, undefined, "other.mjs"))).toBe("ERR_DENIED");
      run.close();
    },
    WAIT,
  );

  it("a plugin whose folder is not a folder is refused before anything starts", () => {
    expect(() => loadSource(join(projectFolder(), "missing"))).toThrow(OrganError);
  });
});

describe("declared rights", () => {
  const ONE = "export async function run() { return 1; }\n";
  /** Tries to write the file of that name in its folder, and says how it went. */
  const WRITER = `import { writeFileSync } from "node:fs";
export async function run({ name }) {
  try { writeFileSync(name, "x"); return "WROTE"; } catch (error) { return error.code; }
}
`;

  it(
    "a plugin that did not declare process_exec for a program is not started, and the kernel is not asked",
    async () => {
      const none = await started(ONE, []);
      expect(await codeOf(none.run.call({}, LONG))).toBe("ERR_RIGHT_NOT_DECLARED");
      none.run.close();
      const one = await started(ONE, [EXEC], { "other.mjs": ONE });
      expect(await codeOf(one.run.call({}, LONG, undefined, "other.mjs"))).toBe(
        "ERR_RIGHT_NOT_DECLARED",
      );
      one.run.close();
    },
    WAIT,
  );

  it(
    "a plugin without fs_write writes nothing, and the sandbox alone refuses it too",
    async () => {
      const raw = [
        systemNode(),
        "--input-type=module",
        "-e",
        `import("./entry.mjs").then(async (m) => console.log(JSON.stringify({ ok: true, answer: await m.run({ name: "raw.txt" }) })));`,
      ];
      const root = projectFolder();
      writePlugin(
        root,
        { "entry.mjs": WRITER },
        { kind: "toolpack", ring: "ring_2b", permissions: [EXEC] },
      );
      const plugin = loadSource(root);
      expect(modeOf(plugin)).toBe("plan");
      const run = await PluginRun.open(
        { client: at.system, appHome: at.home, plugin, goal: "Τρέξε τον έλεγχο" },
        [commandWords(plugin), raw],
      );
      expect((await run.call({ name: "ro.txt" }, LONG)).answer).toEqual({
        ok: true,
        answer: "ERR_ACCESS_DENIED",
      });
      expect(answerOf(await run.command(raw, {}, LONG))).toEqual({ ok: true, answer: "EPERM" });
      expect([existsSync(join(root, "ro.txt")), existsSync(join(root, "raw.txt"))]).toEqual([
        false,
        false,
      ]);
      run.close();
    },
    WAIT,
  );

  it(
    "a plugin with fs_write writes in its own folder and nowhere else",
    async () => {
      const { plugin, run, root } = await started(WRITER, [EXEC, WRITE]);
      expect(modeOf(plugin)).toBe("accept_edits");
      const beside = projectFolder();
      const wrote = async (name: string) => (await run.call({ name }, LONG)).answer;
      expect(await wrote("rw.txt")).toEqual({ ok: true, answer: "WROTE" });
      expect(readFileSync(join(root, "rw.txt"), "utf8")).toBe("x");
      expect(await wrote(`../${basename(beside)}/out.txt`)).toEqual({
        ok: true,
        answer: "ERR_ACCESS_DENIED",
      });
      expect(existsSync(join(beside, "out.txt"))).toBe(false);
      run.close();
    },
    WAIT,
  );
});

describe("a right that is withdrawn", () => {
  /** Writes its process ID into the named file and then stays, until something ends it. */
  const STAYS = `import { writeFileSync } from "node:fs";
export async function run({ name }) {
  if (name === undefined) return "ended";
  writeFileSync(name, String(process.pid));
  await new Promise(() => setInterval(() => {}, 1000));
}
`;
  const isAlive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      // intentionally ignored: a process that is not there is what this asks about
      return false;
    }
  };
  /** The process ID that the program has written, once it runs. */
  const pidIn = async (place: string): Promise<number> => {
    await expect
      .poll(() => existsSync(place) && readFileSync(place, "utf8") !== "", { timeout: LONG })
      .toBe(true);
    return Number(readFileSync(place, "utf8"));
  };

  it(
    "ends the program that runs with it at once, and the run starts nothing more",
    async () => {
      const { run, root } = await started(STAYS, [EXEC, WRITE]);
      const going = codeOf(run.call({ name: "pid.txt" }, FOREVER));
      const pid = await pidIn(join(root, "pid.txt"));
      expect(isAlive(pid)).toBe(true);
      await run.withdraw("fs_write");
      expect(isAlive(pid)).toBe(false);
      expect(await going).toBe("ERR_RIGHT_WITHDRAWN");
      expect(await codeOf(run.call({}, LONG))).toBe("ERR_RIGHT_WITHDRAWN");
      run.close();
    },
    WAIT,
  );

  it(
    "is taken from one run: another plugin goes on, and a right that was never there takes nothing",
    async () => {
      const one = await started(STAYS, [EXEC, WRITE]);
      const other = await started(STAYS, [EXEC, WRITE]);
      const going = codeOf(other.run.call({ name: "pid.txt" }, FOREVER));
      const pid = await pidIn(join(other.root, "pid.txt"));
      await one.run.withdraw("process_exec");
      await other.run.withdraw("fs_read");
      expect(isAlive(pid)).toBe(true);
      expect((await other.run.call({}, LONG)).answer).toEqual({ ok: true, answer: "ended" });
      await other.run.withdraw("process_exec");
      expect(await going).toBe("ERR_RIGHT_WITHDRAWN");
      expect(isAlive(pid)).toBe(false);
      one.run.close();
      other.run.close();
    },
    WAIT,
  );
});
