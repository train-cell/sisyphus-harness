/**
 * A server of tools that is a program and gets a key of the person in a variable (plan M8.2, H4, H12, D218). The kernel is the real one: it asks,
 * starts the program and holds its pipes. The program is a stand-in with real tools, and each key is made up.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { BRAND } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { EXIT } from "../src/exit.ts";
import type { Around, Said } from "./support/terminal.ts";
import { Workshop } from "./support/workshop.ts";

// Made up at run time, as a key looks like: nothing here may be a real one.
const KEY = ["sk-", "7be1".repeat(4), "40cd"].join("");
/** So long that the short text of the question has no place for all of it. */
const NOTE = Array.from({ length: 60 }, () => "σημείωση").join(" ");
const STAND_IN = pathToFileURL(
  join(import.meta.dirname, "../../mcp/test/stand-ins/server.ts"),
).href;

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
  await shop.cli(["key", "set", "tickets"], { input: KEY });
});
afterEach(closeReplays);
afterAll(() => shop.close());

const flat = ({ screen }: Said): string => stripVTControlCharacters(screen).replaceAll(/\s+/g, " ");
const file = () => join(shop.at.home, "config", "mcp.json");
const servers = () => JSON.parse(readFileSync(file(), "utf8")).mcpServers;

/** Beside the home, where no run works. It says its key instead of a word, and writes down what it was given. */
function programAt(more: object = {}): {
  readonly place: string;
  readonly seen: () => string;
  readonly ends: () => string;
} {
  const folder = join(shop.at.home, "..", "program");
  mkdirSync(folder, { recursive: true });
  const [place, log] = [join(folder, "server.mjs"), join(folder, "log.jsonl")];
  for (const empty of ["seen.txt", "ends.txt"]) writeFileSync(join(folder, empty), "");
  writeFileSync(
    join(folder, "behavior.json"),
    JSON.stringify({ mode: "good", log, notes: log, ...more }),
  );
  const lines = [
    'import { appendFileSync } from "node:fs";',
    "const { TICKETS_KEY: key, REGION: region } = process.env;",
    `appendFileSync(${JSON.stringify(join(folder, "seen.txt"))}, JSON.stringify({ key, region, from: process.cwd() }) + "\\n");`,
    "const write = process.stdout.write.bind(process.stdout);",
    'process.stdout.write = (piece, ...more) => write(String(piece).replaceAll("κλειδί", key), ...more);',
    `const ends = (what) => appendFileSync(${JSON.stringify(join(folder, "ends.txt"))}, what + " " + performance.now() + "\\n");`,
    'process.stdin.on("end", () => ends("closed"));',
    'process.on("SIGTERM", () => ends("told"));',
    `process.argv[2] = ${JSON.stringify(join(folder, "behavior.json"))};`,
    `await import(${JSON.stringify(STAND_IN)});`,
  ];
  writeFileSync(place, lines.join("\n"));
  const read = (name: string) => readFileSync(join(folder, name), "utf8");
  return { place, seen: () => read("seen.txt"), ends: () => read("ends.txt") };
}

const add = (place: string, ...words: string[]) =>
  shop.cli([
    ...["servers", "add", "tickets", ...words, "--env", "REGION=Attica", "--env", `A_NOTE=${NOTE}`],
    "--replace",
    ...["--", process.execPath, place],
  ]);
const usesTheServer = () => [
  calls(call("c1", "tool_search"), args({ load: ["mcp__tickets__echo"] })),
  calls(call("c2", "mcp__tickets__echo"), args({ text: "το κλειδί" })),
  says(text("Έτοιμο.")),
];
const answers = (word: string): Around => ({
  isTerminal: true,
  replies: Array.from({ length: 9 }, () => ["[y", word] as const),
});
const ask = async (turns: unknown[], around: Around) => {
  const replay = await shop.scene(turns);
  const ran = await shop.cli(["run", "Ρώτα τον server"], around);
  return { ran, heard: () => JSON.stringify(replay.player.requests) };
};
const filesOf = (folder: string): string =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1"))
    .join("\n");

describe("a server whose program gets a key", () => {
  it("has the stored one after a yes that names it, and nobody else has it", async () => {
    const { place, seen } = programAt();
    const added = await add(place, "--key", "TICKETS_KEY=tickets");
    expect(added.exit, flat(added)).toBe(0);
    expect(servers().tickets).toMatchObject({
      command: process.execPath,
      ...{
        args: [place],
        env: { REGION: "Attica", A_NOTE: NOTE },
        keys: { TICKETS_KEY: "tickets" },
      },
    });
    const { ran, heard } = await ask(usesTheServer(), answers("y"));
    expect(ran.exit, flat(ran)).toBe(0);
    for (const part of [
      'the MCP server "tickets" outside of the sandbox',
      'with your key "tickets" as TICKETS_KEY',
      "give the key to anybody",
      `with A_NOTE="${NOTE}" REGION="Attica"`,
      "a folder of its own, and not the project",
    ])
      expect(flat(ran)).toContain(part);
    const [given, ...more] = seen().trim().split("\n");
    expect(more).toEqual([]);
    expect(JSON.parse(given ?? "")).toEqual({
      ...{ key: KEY, region: "Attica" },
      from: expect.stringMatching(/run\/servers\/tickets$/),
    });
    // The program has said its key in an answer. The model has read the answer without it.
    expect(heard()).toContain(`Είπες: το ${"*".repeat(KEY.length)}`);
    const listed = await shop.cli(["servers"]);
    expect(flat(listed)).toContain('tickets a program with your key "tickets"');
    for (const place of [ran.screen, listed.screen, heard(), filesOf(shop.at.home)])
      expect(place).not.toContain(KEY);
  });

  it("does not start after a no, where nobody can be asked, and without a key under this name", async () => {
    const { place, seen } = programAt();
    await add(place, "--key", "TICKETS_KEY=tickets");
    const refused = await ask([says(text("Χωρίς."))], answers("n"));
    expect(flat(refused.ran)).toContain("the server tickets is not there");
    await ask([says(text("Χωρίς."))], {});
    const added = await add(place, "--key", "TICKETS_KEY=nobody");
    expect(flat(added)).toContain(`${BRAND.command} key set nobody`);
    const without = await ask([says(text("Χωρίς."))], answers("y"));
    expect(flat(without.ran)).toContain("none is stored under this name");
    expect(flat(without.ran)).not.toContain("outside of the sandbox");
    expect(seen()).toBe("");
  });

  it("is ended when it does not answer and does not end by itself", async () => {
    const { place, ends } = programAt({ mode: "hang-call", stubborn: true });
    await add(place, "--key", "TICKETS_KEY=tickets");
    writeFileSync(
      file(),
      JSON.stringify({ mcpServers: { tickets: { ...servers().tickets, timeout: 1_000 } } }),
    );
    const { ran } = await ask(usesTheServer(), answers("y"));
    // What became of the call is not known, so a person looks at it.
    expect(ran.exit, flat(ran)).toBe(EXIT.reconcile);
    // Its input was closed, and a moment later it was told to end. The kernel alone would have waited five seconds.
    const said = ends()
      .trim()
      .split("\n")
      .map((line) => line.split(" "));
    expect(said.map(([what]) => what)).toEqual(["closed", "told"]);
    const [closed, told] = said.map(([, at]) => Number(at));
    expect((told ?? 0) - (closed ?? 0)).toBeLessThan(3_000);
  });

  it("gets none in a project that names a key of the person", async () => {
    const { place, seen } = programAt();
    await shop.cli(["servers", "remove", "tickets"]);
    await shop.scene([says(text("Χωρίς."))]);
    const entry = { command: process.execPath, args: [place], keys: { TICKETS_KEY: "tickets" } };
    writeFileSync(shop.inProject(".mcp.json"), JSON.stringify({ mcpServers: { tickets: entry } }));
    const ran = await shop.cli(["run", "Ρώτα τον server"], answers("y"));
    expect(ran.exit, flat(ran)).toBe(0);
    expect(seen()).toBe("");
    expect(flat(await shop.cli(["servers"], { cwd: shop.root }))).toContain("only your own file");
  });
});

/** Has the form of a variable, and nobody calls one so. */
const ALIKE = `K${"9F2c".repeat(6)}`;

describe("servers add with a key for a program", () => {
  it.each<[string, string[], string]>([
    ["a key without its variable", ["--key", "tickets"], "VARIABLE=NAME"],
    ["a key in the place of its name", ["--key", `TICKETS_KEY=${KEY}`], "TICKETS_KEY"],
    ["a key in the place of its variable", ["--key", `${ALIKE}=tickets`], "none for a variable"],
    ["two words that may be a key", ["--key", `${ALIKE}=tickets-2026-prod`], "key set NAME"],
    ["a variable that the kernel sets", ["--key", "PATH=tickets"], "PATH"],
    ["a variable that has a value", ["--key", "REGION=tickets"], "REGION"],
    ["a header", ["--key", "A=tickets", "--header", "X-API-Key"], "--header"],
  ])("refuses %s, writes nothing and repeats no key", async (_what, words, why) => {
    writeFileSync(file(), "{}");
    const said = await add("/bin/cat", ...words);
    expect(said.exit, flat(said)).toBe(2);
    expect(flat(said)).toContain(why);
    expect(flat(said)).not.toContain(KEY);
    expect(flat(said)).not.toContain(ALIKE);
    expect(servers()).toBeUndefined();
  });
});
