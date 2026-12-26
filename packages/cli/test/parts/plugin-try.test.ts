/**
 * `plugin try FOLDER` (plan §12, point 6): the kit checks a folder, the folder goes into the store as a candidate without being proposed,
 * and a conversation of origin `test` has its tools. Nothing of that conversation counts as use, and no part goes into use.
 * stands in: the replay server, which says what the test wants, for a real model. Nothing else is replaced.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSource } from "@harness/organ-sdk";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { Changes, folderTexts } from "../support/changes.ts";
import { heardOf } from "../support/heard.ts";
import { isInStore, TEMPLATE } from "../support/strangers.ts";
import { Workshop } from "../support/workshop.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/echo-pack", import.meta.url));
const PACK = "echo-pack";
const TOOL = "organ__echo-pack__echo";

let shop: Workshop;
let changes: Changes;
let scratch: string;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  for (const flag of ["tools.deferral", "tools.grown"]) {
    const on = await shop.cli(["flags", "set", flag, "on"]);
    expect(on.exit, on.out + on.err).toBe(0);
  }
  scratch = mkdtempSync(join(tmpdir(), "try-"));
}, 300_000);
afterEach(closeReplays);
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
  return shop.close();
});

const search = (id: string, input: unknown) => calls(call(id, "tool_search"), args(input));

/** The folder of a plugin, copied, with some of its files changed. */
function copyOf(name: string, change: Record<string, string>): string {
  const folder = join(scratch, name);
  for (const [path, body] of Object.entries({ ...folderTexts(FIXTURE), ...change })) {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), body);
  }
  return folder;
}

/** What a try could leave in the home: the folders for tries and for candidates, even when they are empty, and what is in them. */
function leftovers(): string[] {
  return ["try", "candidates"].flatMap((name) =>
    existsSync(join(shop.at.home, name))
      ? [name, ...readdirSync(join(shop.at.home, name)).map((entry) => `${name}/${entry}`)]
      : [],
  );
}

describe("plugin try: a folder is tried in a conversation of origin test, and is not put into use", () => {
  it("has its tools in a conversation of origin test, and the conversation counts nothing as use", async () => {
    const server = await shop.modelSays([
      search("t-1", { query: "echo" }),
      search("t-2", { load: [TOOL] }),
      search("t-3", { call: TOOL, arguments: { text: "Γεια σου κόσμε" } }),
      says(text("Τέλος.")),
    ]);
    const done = await shop.cli(["plugin", "try", FIXTURE, "Δοκίμασε το", "--json"]);
    expect(done.exit, done.out + done.err).toBe(0);
    const told = server.player.requests
      .flatMap(({ request }) =>
        request.messages.filter(({ role }) => role === "tool").map(({ text }) => text),
      )
      .join("\n");
    expect(told).toContain('{"echo":"Γεια σου κόσμε"}');

    const { run_id } = done.json() as { run_id: string };
    const used = await heardOf(shop.at.system, run_id);
    expect(used?.parts ?? []).toEqual([]);
    expect(used?.offered ?? []).not.toContain(PACK);
    // Nothing is in use: the pack is in the store as a candidate, and no version of it is live.
    expect(await changes.live(PACK)).toBeNull();
  });

  it("refuses a folder that the kit refuses, and puts nothing of it into the store", async () => {
    const folder = copyOf("broken", {
      "organ.json": readFileSync(join(FIXTURE, "organ.json"), "utf8")
        .replace('"organ_id": "echo-pack"', '"organ_id": "echo-broken"')
        .replace('"prompt_cost_tokens": 505', '"prompt_cost_tokens": 100'),
    });
    const done = await shop.cli(["plugin", "try", folder, "Δοκίμασε"]);
    expect(done.exit, done.out + done.err).not.toBe(0);
    expect(done.out + done.err).toMatch(/prompt/);
    expect(await changes.live("echo-broken")).toBeNull();
  });

  it("tried twice, the folder is staged again with the same sentence; a changed program under the same version is staged too", async () => {
    await shop.scene([says(text("Έτοιμο."))]);
    const first = await shop.cli(["plugin", "try", FIXTURE, "Δοκίμασε"]);
    expect(first.exit, first.out + first.err).toBe(0);
    await shop.scene([says(text("Έτοιμο."))]);
    const again = await shop.cli(["plugin", "try", FIXTURE, "Δοκίμασε"]);
    expect(again.exit, again.out + again.err).toBe(0);
    expect(again.err).toContain("echo-pack is in the store as a candidate");
    // The store takes the new files under the same version: a candidate is replaced, and the sentence does not say that its files changed.
    const changed = copyOf("same-version", {
      "entry.mjs": `${readFileSync(join(FIXTURE, "entry.mjs"), "utf8")}\n// νέα γραμμή\n`,
    });
    await shop.scene([says(text("Έτοιμο."))]);
    const other = await shop.cli(["plugin", "try", changed, "Δοκίμασε"]);
    expect(other.exit, other.out + other.err).toBe(0);
    expect(other.err).toContain("echo-pack is in the store as a candidate");
    expect(await changes.live(PACK)).toBeNull();
  });

  it("a try that fails or is interrupted leaves nothing in the home's try and candidates folders", async () => {
    // The replay is closed: the model cannot answer, so the run fails after the candidate is staged.
    await closeReplays();
    const failed = await shop.cli(["plugin", "try", FIXTURE, "Δοκίμασε"]);
    expect(failed.exit, failed.out + failed.err).not.toBe(0);
    expect(leftovers()).toEqual([]);
    const interrupted = await shop.cli(["plugin", "try", FIXTURE, "Δοκίμασε"], {
      interrupted: AbortSignal.abort(),
    });
    expect(interrupted.exit, interrupted.out + interrupted.err).not.toBe(0);
    expect(leftovers()).toEqual([]);
  });

  it("says the refusal in Greek when the person's language is Greek", async () => {
    const folder = copyOf("broken-el", {
      "organ.json": readFileSync(join(FIXTURE, "organ.json"), "utf8")
        .replace('"organ_id": "echo-pack"', '"organ_id": "echo-broken"')
        .replace('"prompt_cost_tokens": 505', '"prompt_cost_tokens": 100'),
    });
    const done = await shop.cli(["plugin", "try", folder, "Δοκίμασε"], {
      env: { ...shop.env, LC_ALL: "", LC_MESSAGES: "", LANG: "el_GR.UTF-8" },
    });
    expect(done.exit, done.out + done.err).toBe(1);
    expect(done.out).toContain("Το echo-broken δεν πέρασε τον έλεγχο");
  });

  it("asks the kernel of this program for the check, and not the one that the environment of the process names", async () => {
    const named = process.env.HARNESS_KERNEL_BIN;
    process.env.HARNESS_KERNEL_BIN = join(scratch, "another-kernel");
    try {
      await shop.scene([says(text("Έτοιμο."))]);
      const done = await shop.cli(["plugin", "try", FIXTURE, "Δοκίμασε"]);
      expect(done.exit, done.out + done.err).toBe(0);
    } finally {
      if (named === undefined) delete process.env.HARNESS_KERNEL_BIN;
      else process.env.HARNESS_KERNEL_BIN = named;
    }
  });

  it("says with which rights it is tried, and --rights gives it fewer than it asks for", async () => {
    const folder = copyOf("wide", {
      "organ.json": readFileSync(join(FIXTURE, "organ.json"), "utf8")
        .replace('"organ_id": "echo-pack"', '"organ_id": "echo-wide"')
        .replace(
          '"permissions": [',
          '"permissions": [{ "permission": "fs_read", "scopes": ["."] },',
        ),
    });
    /** The rights in the organ.json of each version that the store holds. */
    const stored = () => {
      const versions = join(shop.at.home, "store", "artifacts", "echo-wide", "versions");
      return readdirSync(versions).map((version) => {
        const organ = readFileSync(join(versions, version, "organ.json"), "utf8");
        const { permissions } = JSON.parse(organ) as { permissions: { permission: string }[] };
        return permissions.map(({ permission }) => permission);
      });
    };
    await shop.scene([says(text("Έτοιμο."))]);
    const fewer = ["plugin", "try", folder, "Δοκίμασε", "--rights", "process_exec"];
    const narrow = await shop.cli(fewer);
    expect(narrow.exit, narrow.out + narrow.err).toBe(0);
    expect(narrow.err).toContain("– reads files, in your project");
    expect(narrow.err).toContain("✓ starts programs, only entry.mjs");
    expect(stored()).toEqual([["process_exec"]]);
    await shop.scene([says(text("Έτοιμο."))]);
    const whole = await shop.cli(["plugin", "try", folder, "Δοκίμασε"]);
    expect(whole.exit, whole.out + whole.err).toBe(0);
    expect(whole.err).toContain("✓ reads files, in your project");
    expect(stored()).toHaveLength(2);
    // A right that it does not ask for is not one that somebody can give.
    const more = await shop.cli(["plugin", "try", folder, "Δοκίμασε", "--rights", "fs_write"]);
    expect(more.exit).toBe(2);
    expect(more.out + more.err).toContain("ERR_RIGHT_NOT_DECLARED");
  });

  it("asks no model when the tools of plugins are switched off, and says how to switch them on", async () => {
    expect((await shop.cli(["flags", "set", "tools.grown", "off"])).exit).toBe(0);
    try {
      const server = await shop.modelSays([says(text("Τέλος."))]);
      const done = await shop.cli(["plugin", "try", FIXTURE, "Δοκίμασε"]);
      expect(server.player.requests).toEqual([]);
      expect(done.exit, done.out + done.err).toBe(6);
      expect(done.screen).toContain("flags set tools.grown on");
    } finally {
      expect((await shop.cli(["flags", "set", "tools.grown", "on"])).exit).toBe(0);
    }
  });

  it("asks no model about a plugin without tools: it is checked and not stored, and the words say that a conversation has nothing of it", async () => {
    const server = await shop.modelSays([says(text("Τέλος."))]);
    const done = await shop.cli(["plugin", "try", TEMPLATE, "Δοκίμασε"]);
    expect(server.player.requests).toEqual([]);
    expect(done.exit, done.out + done.err).toBe(0);
    expect(done.screen).toContain("a conversation has nothing of it");
    expect(done.screen).not.toContain("It is tried with these rights");
    expect(await isInStore(shop, loadSource(TEMPLATE).manifest.organ_id)).toBe(false);
  });

  it("says that there is no such folder, and puts nothing anywhere", async () => {
    const done = await shop.cli(["plugin", "try", join(scratch, "no-such-folder"), "Δοκίμασε"]);
    expect(done.exit, done.out + done.err).toBe(2);
    expect(done.out + done.err).toContain("there is no folder");
    expect(leftovers()).toEqual([]);
  });
});
