/** A plugin runs in the real kernel's sandbox, with its host, and only with the files that it was loaded with. */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { systemNode } from "@harness/hooks";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { KernelHome } from "../../runtime/test/support/kernel-run.ts";
import { commandWords, loadSource, modeOf, OrganError, PluginRun } from "../src/index.ts";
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
const CONTROLLER = new AbortController().signal;

/** A plugin in a project folder of its own, and a run whose rules name exactly its entry. */
async function started(entryBody: string, entry = "entry.mjs") {
  const root = projectFolder();
  writePlugin(
    root,
    { [entry]: entryBody },
    {
      kind: "toolpack",
      ring: "ring_2b",
      permissions: [{ permission: "process_exec", scopes: [entry] }],
    },
  );
  const plugin = loadSource(root);
  const run = await PluginRun.open(
    {
      client: at.system,
      appHome: at.home,
      root,
      goal: "Τρέξε τον έλεγχο του πρόσθετου",
      mode: "accept_edits",
    },
    [commandWords(root, entry)],
  );
  return { plugin, run, root };
}

describe("sandbox", () => {
  it(
    "a plugin answers through the real sandbox, and its answer is the last line",
    async () => {
      const { plugin, run } = await started(
        "export async function run(input) { return { greeting: 'Γεια ' + input.name, size: 2 }; }\n",
      );
      const end = await run.call(plugin, "entry.mjs", { name: "κόσμε" }, 60_000, CONTROLLER);
      expect(end.code).toBe(0);
      expect(end.end).toBe("exited");
      expect(PluginRun.answerOf(end)).toEqual({
        ok: true,
        answer: { greeting: "Γεια κόσμε", size: 2 },
      });
      run.close();
    },
    WAIT,
  );

  it(
    "a file that changed after the plugin was loaded is refused, and the entry does not run",
    async () => {
      const { plugin, run, root } = await started(
        "export async function run() { return 'ran'; }\n",
      );
      writeFileSync(join(root, "entry.mjs"), "export async function run() { return 'changed'; }\n");
      const answer = PluginRun.answerOf(
        await run.call(plugin, "entry.mjs", {}, 60_000, CONTROLLER),
      );
      expect(answer).toEqual({ ok: false, code: "ERR_DIGEST", message: expect.any(String) });
      run.close();
    },
    WAIT,
  );

  it(
    "a plugin that throws gives its code and its message, and the run ends",
    async () => {
      const { plugin, run } = await started(
        "export async function run() { const e = new Error('κάτι πήγε στραβά'); e.code = 'ERR_WANTED'; throw e; }\n",
      );
      const answer = PluginRun.answerOf(
        await run.call(plugin, "entry.mjs", {}, 60_000, CONTROLLER),
      );
      expect(answer).toEqual({ ok: false, code: "ERR_WANTED", message: "κάτι πήγε στραβά" });
      run.close();
    },
    WAIT,
  );

  it(
    "a plugin that prints no answer is a failure, not a success",
    async () => {
      const { plugin, run } = await started(
        "export async function run() { console.log('δεν είμαι απάντηση'); process.exit(0); }\n",
      );
      const answer = PluginRun.answerOf(
        await run.call(plugin, "entry.mjs", {}, 60_000, CONTROLLER),
      );
      expect(answer).toEqual({ ok: false, code: "ERR_NO_ANSWER", message: expect.any(String) });
      run.close();
    },
    WAIT,
  );

  it(
    "a command that no rule names is refused by the kernel before it starts",
    async () => {
      const { plugin, run, root } = await started("export async function run() { return 1; }\n");
      writePlugin(
        join(root, "other"),
        { "other.mjs": "export async function run() { return 2; }\n" },
        { ring: "ring_2b" },
      );
      let caught: unknown;
      try {
        await run.call({ ...plugin, folder: root }, "other/other.mjs", {}, 60_000, CONTROLLER);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as { code?: string }).code).toBe("ERR_APPROVAL_REQUIRED");
      run.close();
    },
    WAIT,
  );

  it("a plugin whose folder is not a folder is refused before anything starts", () => {
    expect(() => loadSource(join(projectFolder(), "missing"))).toThrow(OrganError);
  });
});

describe("declared rights", () => {
  it(
    "a plugin that did not declare process_exec is not started, and the kernel is not asked",
    async () => {
      const root = projectFolder();
      writePlugin(
        root,
        { "entry.mjs": "export async function run() { return 1; }\n" },
        { ring: "ring_2b" },
      );
      const plugin = loadSource(root);
      const run = await PluginRun.open(
        {
          client: at.system,
          appHome: at.home,
          root,
          goal: "Τρέξε τον έλεγχο",
          mode: modeOf(plugin),
        },
        [commandWords(root, "entry.mjs")],
      );
      let caught: unknown;
      try {
        await run.call(plugin, "entry.mjs", {}, 60_000, CONTROLLER);
      } catch (error) {
        caught = error;
      }
      expect((caught as OrganError).code).toBe("ERR_RIGHT_NOT_DECLARED");
      run.close();
    },
    WAIT,
  );

  it(
    "a plugin without fs_write runs read-only: the sandbox refuses its write in its own folder",
    async () => {
      const root = projectFolder();
      const rawWrite = [
        systemNode(),
        "--input-type=module",
        "-e",
        `import("node:fs").then((f) => { try { f.writeFileSync("ro.txt", "x"); console.log(JSON.stringify({ ok: true, answer: "WROTE" })); } catch (e) { console.log(JSON.stringify({ ok: true, answer: e.code })); } });`,
      ];
      writePlugin(
        root,
        { "entry.mjs": "export async function run() { return 1; }\n" },
        {
          kind: "toolpack",
          ring: "ring_2b",
          permissions: [{ permission: "process_exec", scopes: ["entry.mjs"] }],
        },
      );
      const plugin = loadSource(root);
      expect(modeOf(plugin)).toBe("plan");
      const run = await PluginRun.open(
        {
          client: at.system,
          appHome: at.home,
          root,
          goal: "Τρέξε τον έλεγχο",
          mode: modeOf(plugin),
        },
        [commandWords(root, "entry.mjs"), rawWrite],
      );
      const answer = PluginRun.answerOf(await run.command(rawWrite, {}, 60_000, CONTROLLER));
      expect(answer).toEqual({ ok: true, answer: "EPERM" });
      expect(existsSync(join(root, "ro.txt"))).toBe(false);
      run.close();
    },
    WAIT,
  );

  it(
    "a plugin with fs_write may write in its own folder",
    async () => {
      const root = projectFolder();
      const rawWrite = [
        systemNode(),
        "--input-type=module",
        "-e",
        `import("node:fs").then((f) => { f.writeFileSync("rw.txt", "x"); console.log(JSON.stringify({ ok: true, answer: "WROTE" })); });`,
      ];
      writePlugin(
        root,
        { "entry.mjs": "export async function run() { return 1; }\n" },
        {
          kind: "toolpack",
          ring: "ring_2b",
          permissions: [
            { permission: "process_exec", scopes: ["entry.mjs"] },
            { permission: "fs_write", scopes: ["."] },
          ],
        },
      );
      const plugin = loadSource(root);
      expect(modeOf(plugin)).toBe("accept_edits");
      const run = await PluginRun.open(
        {
          client: at.system,
          appHome: at.home,
          root,
          goal: "Τρέξε τον έλεγχο",
          mode: modeOf(plugin),
        },
        [rawWrite],
      );
      expect(PluginRun.answerOf(await run.command(rawWrite, {}, 60_000, CONTROLLER))).toEqual({
        ok: true,
        answer: "WROTE",
      });
      run.close();
    },
    WAIT,
  );
});
