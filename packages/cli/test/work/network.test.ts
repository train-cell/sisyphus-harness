/**
 * The table of the network (plan §16.3): every file of the product that opens a connection is named by a row, and every row names a file
 * that does open one. A new caller that no row names fails here, so the privacy page cannot leave it out.
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { type FeatureFlag, RADAR } from "../../src/work/flags.ts";
import { NETWORK_ROWS, onNowOf } from "../../src/work/network.ts";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

/** What opens a connection to an address, in the languages of the product. A bare socket to this computer's kernel is not one. */
const CALLS: readonly RegExp[] = [
  /\bfetch\(/,
  /new WebSocket\(/,
  /\bhttps?\.request\(/,
  /\bhttp\.client\.(?:HTTPS?Connection)\(/,
  /\burlopen\(/,
  /\bureq::/,
  /\bTcpStream::connect/,
  /\bcreate_connection\(/,
];
const ROOTS = ["packages", "crates", "python", "apps/web/src"];
const SKIPPED = new Set(["node_modules", "test", "tests", "examples", "target", "dist", ".cache"]);

function sourceFiles(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    if (SKIPPED.has(name)) return [];
    const path = join(folder, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(?:ts|tsx|rs|py)$/.test(name) ? [path] : [];
  });
}

/**
 * Files that have one of the words above in a string and open no connection. Each one says why, so that a real caller cannot hide here
 * unnoticed: the list is read again by the test, and a file that stops having the word is then not on it.
 */
const WORDS_ONLY: Readonly<Record<string, string>> = {
  "crates/harness-trust/src/rules/review.rs":
    "a list of the names of programs and of calls that a review looks for in a command; it connects to nothing",
};

/** The files of the repository that open a connection, as their paths from the root. */
function callersOf(): string[] {
  return ROOTS.flatMap((root) => sourceFiles(join(ROOT, root)))
    .filter((path) => CALLS.some((call) => call.test(readFileSync(path, "utf8"))))
    .filter((path) => !(relative(ROOT, path).split("\\").join("/") in WORDS_ONLY))
    .map((path) => relative(ROOT, path).split("\\").join("/"))
    .sort();
}

describe("the table of the network", () => {
  it("names every file that opens a connection, and nothing else", () => {
    const named = NETWORK_ROWS.flatMap(({ files }) => files).sort();
    expect(callersOf().filter((path) => !named.includes(path))).toEqual([]);
  });

  it("names only files that exist and that open a connection", () => {
    for (const { id, files } of NETWORK_ROWS)
      for (const file of files) {
        const text = readFileSync(join(ROOT, file), "utf8");
        expect([id, file, CALLS.some((call) => call.test(text))]).toEqual([id, file, true]);
      }
  });

  it("has a key for each row, and each key is used once", () => {
    const keys = NETWORK_ROWS.map(({ id }) => id);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key).toMatch(/^[a-z][a-z0-9_]*$/);
  });
});

describe("what is on now", () => {
  const homes: string[] = [];
  afterAll(() => {
    for (const home of homes) rmSync(home, { recursive: true, force: true });
  });
  const home = (models?: object): string => {
    const folder = mkdtempSync(join(tmpdir(), "network-"));
    homes.push(folder);
    if (models !== undefined) {
      mkdirSync(join(folder, "config"), { recursive: true });
      writeFileSync(join(folder, "config", "models.json"), JSON.stringify(models));
    }
    return folder;
  };
  const radar = (on: boolean): FeatureFlag[] => [
    {
      flag_id: RADAR,
      model_id: "*",
      value: { kind: "switch", value: on },
      default_value: { kind: "switch", value: false },
      proven_benefit: false,
    } as FeatureFlag,
  ];

  it("a fresh home has no provider outside this computer, and the radar is off", async () => {
    const on = await onNowOf(home(), radar(false));
    expect(on).toEqual({ model_provider: false, radar_feeds: false });
  });

  it("a provider at an address outside this computer is on now, one on this computer is not", async () => {
    const outside = await onNowOf(
      home({
        default: null,
        providers: [
          { id: "cloud", dialect: "openai", base_url: "https://api.example.com/v1", models: [] },
        ],
      }),
      [],
    );
    expect(outside.model_provider).toBe(true);
    const inside = await onNowOf(
      home({
        default: null,
        providers: [
          { id: "here", dialect: "openai", base_url: "http://127.0.0.1:8080/v1", models: [] },
        ],
      }),
      [],
    );
    expect(inside.model_provider).toBe(false);
  });

  it("the radar is on now when its switch is on", async () => {
    expect((await onNowOf(home(), radar(true))).radar_feeds).toBe(true);
  });
});
