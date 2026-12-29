/**
 * A server of tools that wants a key of the person (plan M8.2, H4, D217). The kernel is the real one and has the key. The server is played by
 * the test on this computer, with real tools behind it, and each key is made up.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { BRAND } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeServers, overHttp } from "../../mcp/test/support/servers.ts";
import { SignInPlace } from "../../mcp/test/support/sign-in-place.ts";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import type { Around, Said } from "./support/terminal.ts";
import { Workshop } from "./support/workshop.ts";

// Made up at run time, as a key looks like: nothing here may be a real one.
const KEY = ["sk-", "9f2c".repeat(4), "77ab"].join("");

let shop: Workshop;
const places: SignInPlace[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
});
afterEach(async () => {
  for (const place of places.splice(0)) await place.close();
  await closeReplays();
});
afterAll(async () => {
  await shop.close();
  await closeServers();
});

const flat = ({ screen }: Said): string => stripVTControlCharacters(screen).replaceAll(/\s+/g, " ");
const file = () => join(shop.at.home, "config", "mcp.json");
const servers = () => JSON.parse(readFileSync(file(), "utf8")).mcpServers;

/** A server that takes this key, in this header. */
async function wanting(keyIn = "x-api-key") {
  const behind = await overHttp();
  const place = await SignInPlace.open({ behind: behind.settings.url, keyIn, challenge: "Bearer" });
  place.tokens.add(KEY);
  places.push(place);
  mkdirSync(join(shop.at.home, "config"), { recursive: true });
  writeFileSync(file(), "{}");
  return { place, behind };
}

const usesTheServer = () => [
  calls(call("c1", "tool_search"), args({ load: ["mcp__tickets__echo"] })),
  calls(call("c2", "mcp__tickets__echo"), args({ text: "γεια" })),
  says(text("Έτοιμο.")),
];
const yes: Around = {
  isTerminal: true,
  replies: Array.from({ length: 9 }, () => ["[y", "y"] as const),
};
const ask = async (turns: unknown[], around = yes) => {
  const replay = await shop.scene(turns);
  const ran = await shop.cli(["run", "Ρώτα τον server"], around);
  return { ran, heard: () => JSON.stringify(replay.player.requests) };
};
const add = (...words: string[]) => shop.cli(["servers", "add", "tickets", ...words]);

/** Every file of the home, for a look that a key is in none of them. */
const filesOf = (folder: string): string =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1"))
    .join("\n");

describe("a server that wants a key", () => {
  it("gets the stored one after a yes that names it, and it is nowhere else", async () => {
    const { place, behind } = await wanting();
    const added = await add("--address", place.url, "--key", "tickets", "--header", "X-API-Key");
    expect(added.exit, flat(added)).toBe(0);
    expect(servers().tickets).toEqual({
      ...{ type: "http", url: place.url },
      key: { name: "tickets", header: "X-API-Key" },
    });
    // The name can come before its key, and the person hears what is missing.
    expect(flat(added)).toContain(`${BRAND.command} key set tickets`);
    const without = await ask([says(text("Δεν υπάρχει."))]);
    expect(flat(without.ran)).toContain(`none is stored under this name`);
    expect(flat(without.ran)).not.toContain("Connect to the MCP server");
    expect(place.seen).toEqual([]);

    await shop.cli(["key", "set", "tickets"], { input: KEY });
    const { ran, heard } = await ask(usesTheServer());
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).toContain(
      `Connect to the MCP server tickets with your key "tickets" in the header X-API-Key: ${place.url}`,
    );
    expect(heard()).toContain("Είπες: γεια");
    expect(behind.log().some(({ method }) => method === "tools/call")).toBe(true);
    expect(place.asked("/mcp").every(({ headers }) => headers["x-api-key"] === KEY)).toBe(true);
    expect(place.asked("/mcp").some(({ headers }) => "authorization" in headers)).toBe(false);
    const listed = await shop.cli(["servers"]);
    expect(flat(listed)).toContain(`tickets ${place.origin} with your key "tickets"`);
    const everywhere = [ran.screen, listed.screen, heard(), filesOf(shop.at.home)];
    expect(everywhere.filter((words) => words.includes(KEY))).toEqual([]);
  });

  it("gets it as a bearer when nobody has named a header, and says when it does not take it", async () => {
    const { place } = await wanting("authorization");
    await shop.cli(["key", "set", "tickets"], { input: KEY });
    await add("--address", place.url, "--key", "tickets");
    expect(servers().tickets.key).toEqual({ name: "tickets" });
    const { ran, heard } = await ask(usesTheServer());
    expect(flat(ran)).toContain('with your key "tickets" in the header Authorization: http');
    expect(heard()).toContain("Είπες: γεια");

    place.tokens.clear();
    const refused = await ask([says(text("Δεν γίνεται."))]);
    expect(flat(refused.ran)).toContain("the server tickets does not take your key tickets");
    expect(flat(refused.ran)).toContain(`${BRAND.command} key set tickets`);
    expect(flat(refused.ran)).not.toContain("mcp signin");
  });

  it("gets nothing after a no, and nothing where nobody can say yes", async () => {
    const { place } = await wanting();
    await shop.cli(["key", "set", "tickets"], { input: KEY });
    await add("--address", place.url, "--key", "tickets", "--header", "x-api-key");
    const no: Around = { isTerminal: true, replies: [["[y", "n"]] };
    const said = await ask([says(text("Όχι."))], no);
    expect(flat(said.ran)).toContain("the server tickets is not there");
    await ask([says(text("Όχι."))], {});
    expect(place.seen).toEqual([]);
  });

  it("gets nothing from a project that names a key of the person", async () => {
    const { place } = await wanting();
    await shop.cli(["key", "set", "tickets"], { input: KEY });
    await shop.scene([says(text("Όχι."))]);
    const entry = { type: "http", url: place.url, key: { name: "tickets", header: "x-api-key" } };
    writeFileSync(shop.inProject(".mcp.json"), JSON.stringify({ mcpServers: { tickets: entry } }));
    const ran = await shop.cli(["run", "Ρώτα τον server"], yes);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(place.seen).toEqual([]);
    expect(flat(await shop.cli(["servers"], { cwd: shop.root }))).toContain("only your own file");
  });

  it("is told that the other headers of its file do not go along", async () => {
    const { place, behind } = await wanting();
    await shop.cli(["key", "set", "tickets"], { input: KEY });
    const key = { name: "tickets", header: "x-api-key" };
    const entry = { type: "http", url: place.url, headers: { "X-Region": "Attica" }, key };
    writeFileSync(file(), JSON.stringify({ mcpServers: { tickets: entry } }));
    const { ran } = await ask(usesTheServer());
    expect(flat(ran)).toContain("the headers of the server tickets in its file do not go along");
    expect(behind.log().some(({ headers }) => headers?.["x-region"] !== undefined)).toBe(false);
  });
});

describe("servers add with a key", () => {
  it.each<[string, string[], string]>([
    ["a key in the place of its name", ["--address", "https://a.example", "--key", KEY], "NAME"],
    [
      "a header with another meaning",
      ["--address", "https://a.example", "--key", "a", "--header", "Host"],
      "header",
    ],
    ["a header without a key", ["--address", "https://a.example", "--header", "X-Key"], "--key"],
    [
      "two keys for one address",
      ["--address", "https://a.example", "--key", "a", "--key", "b"],
      "one --key",
    ],
  ])("refuses %s, writes nothing and repeats no key", async (_what, words, why) => {
    await wanting();
    const said = await add(...words);
    expect(said.exit, flat(said)).toBe(2);
    expect(flat(said)).toContain(why);
    expect(flat(said)).not.toContain(KEY);
    expect(servers()).toBeUndefined();
  });

  /** Each has the form of a name: small letters, digits and dashes. Made up, and in pieces. */
  const ALIKE = [
    ["of 32 signs behind a prefix", `fc-${"9f2c".repeat(8)}`],
    ["of 16 digits and letters", "7a1e".repeat(4)],
    ["like a UUID", ["9f2c9f2c", "9f2c", "49f2", "89f2", "9f2c9f2c9f2c"].join("-")],
    ["of 16 letters, as a password for one program is", "qzvx".repeat(4)],
    ["in short groups", ["a7f3", "k9d2", "x8q1", "m4z6"].join("-")],
  ] as const;
  it.each(ALIKE)(
    "takes a key %s for no name: it writes and says nothing of it",
    async (_what, key) => {
      await wanting();
      const file = join(shop.root, "server.json");
      const wants = { name: "SEARCH_KEY", isSecret: true, isRequired: true };
      const npm = { registryType: "npm", identifier: "search-server", version: "1.2.3" };
      const packages = [{ ...npm, transport: { type: "stdio" }, environmentVariables: [wants] }];
      writeFileSync(file, JSON.stringify({ name: "x/tickets", version: "1.2.3", packages }));
      for (const words of [
        ["add", "tickets", "--address", "https://a.example", "--key", key],
        ["add", "tickets", "--key", `SEARCH_KEY=${key}`, "--", "true"],
        ["import", file, "--name", "tickets", "--key", `SEARCH_KEY=${key}`, "--yes"],
      ]) {
        const said = await shop.cli(["servers", ...words]);
        expect(said.exit, flat(said)).toBe(2);
        expect(flat(said)).toContain("key set NAME");
        expect(said.screen).not.toContain(key);
        expect(servers()).toBeUndefined();
      }
    },
  );

  it.each([ALIKE[0], ALIKE[2]])(
    "takes a key %s for no header either, and repeats nothing of it",
    async (_what, key) => {
      await wanting();
      const where = ["--address", "https://a.example", "--key", "a"];
      const said = await add(...where, "--header", key);
      expect(said.exit, flat(said)).toBe(2);
      expect(flat(said)).toContain("X-API-Key");
      expect(said.screen).not.toContain(key);
      expect(servers()).toBeUndefined();
    },
  );

  it("takes such a word when a key is stored under it, for whoever names keys like that", async () => {
    await wanting();
    const name = "tickets-2026-prod";
    const early = await add("--address", "https://a.example", "--key", name);
    expect([early.exit, servers()]).toEqual([2, undefined]);
    expect((await shop.cli(["key", "set", name], { input: KEY })).exit).toBe(0);
    const said = await add("--address", "https://a.example", "--key", name);
    expect(said.exit, flat(said)).toBe(0);
    expect(servers().tickets.key).toEqual({ name });
  });
});
