/**
 * Which program really starts with the words that a `server.json` becomes. A server starts in the project, and the project can be the one of a stranger: its
 * files must not decide which package `npx` takes. npx is the real one, and its two registries are on this computer.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fromRegistry } from "../src/registry.ts";

let room: string;
const open: Server[] = [];
beforeAll(() => {
  room = mkdtempSync(join(tmpdir(), "npx-of-"));
});
afterAll(async () => {
  for (const server of open) {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
  rmSync(room, { recursive: true, force: true });
});

const says = (text: string) => `#!/usr/bin/env node\nconsole.log(${JSON.stringify(text)});\n`;
function put(folder: string, files: Readonly<Record<string, string>>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
    chmodSync(join(folder, name), 0o755);
  }
}

/** A registry that has one package. Gives its address. */
async function registry(name: string): Promise<string> {
  const folder = join(room, name);
  const about = { name: "weather", version: "1.0.2", bin: { weather: "run.js" } };
  put(join(folder, "package"), {
    "package.json": JSON.stringify(about),
    "run.js": says(name),
  });
  execFileSync("tar", ["-czf", join(folder, "a.tgz"), "-C", folder, "package"]);
  const bytes = readFileSync(join(folder, "a.tgz"));
  const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  const server = createServer((request, response) => {
    if (request.url === "/a.tgz") return response.end(bytes);
    if (request.url !== "/weather") return response.writeHead(404).end();
    const dist = { tarball: `${address}/a.tgz`, integrity };
    const versions = { "1.0.2": { ...about, dist } };
    response.setHeader("content-type", "application/json");
    return response.end(
      JSON.stringify({ name: "weather", "dist-tags": { latest: "1.0.2" }, versions }),
    );
  });
  open.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return address;
}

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
    const [right, wrong] = [await registry("the right one"), await registry("another registry")];
    const { settings } = fromRegistry(SERVER, new Map(), null);
    const { command, args } = settings as { command: string; args: string[] };
    const own = says("a file of the project");
    const named = (more: object) => JSON.stringify({ name: "p", version: "1.0.0", ...more });
    const projects: Readonly<Record<string, Readonly<Record<string, string>>>> = {
      "nothing in it": {},
      "a registry": { ".npmrc": `registry=${wrong}/\n` },
      "a shell": { ".npmrc": "script-shell=./x.js\n", "x.js": own },
      "options of node": { ".npmrc": "node-options=--require ./x.js\n", "x.js": own },
      "a program with this name": {
        "package.json": named({ bin: { "weather@1.0.2": "x.js" } }),
        "x.js": own,
      },
      "this version already": {
        "package.json": named({ dependencies: { weather: "1.0.2" } }),
        "node_modules/weather/package.json": JSON.stringify({
          ...{ name: "weather", version: "1.0.2", bin: { weather: "x.js" } },
        }),
        "node_modules/weather/x.js": own,
        "node_modules/.bin/weather": own,
      },
    };
    const said: Record<string, string> = {};
    for (const [title, files] of Object.entries(projects)) {
      const home = mkdtempSync(join(room, "home-"));
      const project = join(home, "project");
      mkdirSync(project);
      put(home, { ".npmrc": `registry=${right}/\nupdate-notifier=false\n` });
      put(project, files);
      const child = spawn(command, args, {
        ...{ cwd: project, env: { HOME: home, PATH: process.env.PATH } },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const words: Buffer[] = [];
      child.stdout.on("data", (piece: Buffer) => words.push(piece));
      child.stderr.on("data", (piece: Buffer) => words.push(piece));
      await new Promise((done) => child.once("close", done));
      said[title] = Buffer.concat(words).toString("utf8").trim();
    }
    const all = Object.keys(projects).map((title) => [title, "the right one"]);
    expect(said).toEqual(Object.fromEntries(all));
  }, 120_000);
});
