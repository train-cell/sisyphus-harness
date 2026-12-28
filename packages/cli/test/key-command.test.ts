/**
 * A key that a program of the person prints, such as a password manager (plan H12). The program is a script of this test and never a password
 * manager, the provider is played, and the kernel, the commands and the run are the real ones.
 */
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { type NamedServer, nameServer } from "./support/named-server.ts";
import { Workshop } from "./support/workshop.ts";

const ID = "big-model";
const HALVES = [["sk", "example"].join("-"), `-${"p6".repeat(12)}`] as const;
const KEY = HALVES.join("");
let shop: Workshop;
const open: NamedServer[] = [];

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const server of open.splice(0)) await server.close();
  await closeReplays();
});
afterAll(() => shop.close());

/** A model that wants the key, from a provider with the name that a command gives it. */
async function scene(turns: unknown[], secret: string) {
  const replay = await shop.scene(turns);
  const named = await nameServer(replay, ID);
  named.key = KEY;
  open.push(named);
  const provider = {
    ...{ id: "cloud", dialect: "openai", base_url: `${named.url}/v1`, secret },
    models: [{ id: ID, context_window: 128_000, max_output_tokens: 4_096 }],
  };
  shop.models({ default: `cloud/${ID}`, providers: [provider] });
  return named;
}

const starts = () => join(shop.at.home, "..", "starts");
const count = () => (existsSync(starts()) ? readFileSync(starts(), "utf8").length : 0);

/** It notes each start with its words, and then does what these lines say. */
function program(lines: string): string {
  const path = join(realpathSync(join(shop.at.home, "..")), "manager");
  writeFileSync(path, `#!/bin/sh\nprintf x >> '${starts()}'\n${lines}\n`);
  chmodSync(path, 0o700);
  return path;
}
const PRINTS = `printf '%s%s\\n' '${HALVES[0]}' '${HALVES[1]}'`;

const filesWithKey = () =>
  readdirSync(shop.at.home, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => readFileSync(path).includes(KEY));

const status = async (name: string) =>
  (await shop.cli(["key", "status", name, "--json"])).json() as object;

describe("key command", () => {
  it("lets a program print the key for a run, and nobody but the provider sees it", async () => {
    const named = await scene([says(text("Έτοιμο."))], "cloud-key");
    const set = await shop.cli(["key", "command", "cloud-key", "--", program(PRINTS), "read"]);
    expect(set).toMatchObject({ exit: 0, out: "✓ cloud-key is what the program prints\n" });
    expect(count()).toBe(1);
    const said = await shop.cli(["key", "status", "cloud-key"]);
    expect(said.out).toBe("✓ cloud-key comes from a program of yours\n");

    const done = await shop.cli(["run", "--json", "Τι κάνει;"]);
    expect([done.exit, done.json()]).toMatchObject([0, { answer: "Έτοιμο." }]);
    expect(named.asked.map(({ authorization }) => authorization)).toEqual([`Bearer ${KEY}`]);
    expect(count()).toBe(1);
    expect(set.out + set.err + said.out + done.out + done.err).not.toContain(KEY);
    const { run_id } = done.json() as { run_id: string };
    const { events } = await shop.at.system.call("run.events", { run_id, after_seq: 0 });
    expect(JSON.stringify(events)).not.toContain(KEY);
    expect(filesWithKey()).toEqual([]);
  });

  it("is replaced by a key that is typed, and forgotten with key delete", async () => {
    await shop.cli(["key", "command", "one-key", "--", program(PRINTS)]);
    expect(await status("one-key")).toEqual({ name: "one-key", is_set: true, from_command: true });
    await shop.cli(["key", "set", "one-key"], { input: "a-word-for-this-test" });
    expect(await status("one-key")).toEqual({ name: "one-key", is_set: true });
    await shop.cli(["key", "command", "one-key", "--", program(PRINTS)]);
    expect((await shop.cli(["key", "delete", "one-key"])).exit).toBe(0);
    expect(await status("one-key")).toEqual({ name: "one-key", is_set: false });
  });

  it.each([
    ["that prints no key", () => [program("echo a secret word")], 6, "one line with a key"],
    ["that ends with an error", () => [program(`${PRINTS}\nexit 3`)], 6, "ended with an error"],
    ["that is not there", () => [join(shop.at.home, "nothing")], 6, "not there"],
    ["without its whole path", () => ["op", "read", "x"], 2, "whole path"],
    ["as a line of a shell", () => [`${program(PRINTS)} read | cat`], 6, "not there"],
    ["with a key among its words", () => ["/bin/echo", KEY], 2, "looks like a key"],
  ])("keeps no program %s", async (_, words, exit, why) => {
    const said = await shop.cli(["key", "command", "bad-key", "--", ...words()]);
    expect(said).toMatchObject({ exit, out: "" });
    expect(said.err).toContain(why);
    expect(said.err).not.toMatch(/secret word/);
    expect(said.err).not.toContain(KEY);
    expect(await status("bad-key")).toEqual({ name: "bad-key", is_set: false });
  });
});
