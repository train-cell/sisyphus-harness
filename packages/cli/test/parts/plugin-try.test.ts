/**
 * `plugin try FOLDER` (plan §12, point 6): the kit checks a folder, the folder goes into the store as a candidate without being proposed,
 * and a conversation of origin `test` has its tools. Nothing of that conversation counts as use, and no part goes into use.
 * stands in: the replay server, which says what the test wants, for a real model. Nothing else is replaced.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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
});
