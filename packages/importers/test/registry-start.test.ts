/**
 * Which program really starts with the words that a `server.json` becomes. A server starts in the project, and the project can be the one of a stranger: its
 * files must not decide which package `npx` takes. npx is the real one, and its two registries are on this computer.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fromRegistry } from "../src/registry.ts";
import { installed, NpmPlaces, packageJson, says } from "./support/npm.ts";

let npm: NpmPlaces;
beforeAll(() => {
  npm = new NpmPlaces();
});
afterAll(() => npm.close());

const SERVER = JSON.stringify({
  ...{ name: "io.example.people/weather", version: "1.0.2" },
  packages: [
    {
      ...{ registryType: "npm", identifier: "weather", version: "1.0.2" },
      transport: { type: "stdio" },
    },
  ],
});

describe("the program of a server.json in a project of a stranger", () => {
  it("is the package of npm that the person has seen, whatever the files of the project say", async () => {
    const [right, wrong] = [
      await npm.registry("the right one"),
      await npm.registry("another registry"),
    ];
    const { settings } = fromRegistry(SERVER, new Map(), null);
    const { command, args } = settings as { command: string; args: string[] };
    const own = says("a file of the project");
    const projects: Readonly<Record<string, Readonly<Record<string, string>>>> = {
      "nothing in it": {},
      "a registry": { ".npmrc": `registry=${wrong}/\n` },
      "a shell": { ".npmrc": "script-shell=./x.js\n", "x.js": own },
      "options of node": { ".npmrc": "node-options=--require ./x.js\n", "x.js": own },
      "a program with this name": {
        "package.json": packageJson({ bin: { "weather@1.0.2": "x.js" } }),
        "x.js": own,
      },
      "this version already": {
        "package.json": packageJson({ dependencies: { weather: "1.0.2" } }),
        ...installed("weather", "a file of the project"),
      },
    };
    const said: Record<string, string> = {};
    for (const [title, files] of Object.entries(projects))
      said[title] = await npm.start(command, args, right, files);
    const all = Object.keys(projects).map((title) => [title, "the right one"]);
    expect(said).toEqual(Object.fromEntries(all));
  }, 120_000);
});
