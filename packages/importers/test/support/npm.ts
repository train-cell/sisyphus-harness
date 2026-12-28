/** Registries of npm on this computer, each with one package `weather` that says which registry it came from. The npx that asks them is the real one. */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

type Files = Readonly<Record<string, string>>;

/** A program of node that says one text. */
export const says = (text: string) =>
  `#!/usr/bin/env node\nconsole.log(${JSON.stringify(text)});\n`;
export const packageJson = (more: object) =>
  JSON.stringify({ name: "p", version: "1.0.0", ...more });

/** A `node_modules` that has `weather` already, as a program of the project. */
export const installed = (name: string, text: string): Files => ({
  [`node_modules/${name}/package.json`]: JSON.stringify({
    ...{ name, version: "1.0.2", bin: { [name]: "x.js" } },
  }),
  [`node_modules/${name}/x.js`]: says(text),
  [`node_modules/.bin/${name}`]: says(text),
});

function put(folder: string, files: Files): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
    chmodSync(join(folder, name), 0o755);
  }
}

export class NpmPlaces {
  readonly #room = mkdtempSync(join(tmpdir(), "npx-of-"));
  readonly #open: Server[] = [];

  /** A registry that has one package. Gives its address. */
  async registry(name: string): Promise<string> {
    const folder = join(this.#room, name);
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
    this.#open.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return address;
  }

  /** What the program says that these words start in a new project with these files. The person has `registry` in their own home. */
  async start(command: string, args: readonly string[], registry: string, files: Files) {
    const home = mkdtempSync(join(this.#room, "home-"));
    const project = join(home, "project");
    mkdirSync(project);
    put(home, { ".npmrc": `registry=${registry}/\nupdate-notifier=false\n` });
    put(project, files);
    const child = spawn(command, args, {
      ...{ cwd: project, env: { HOME: home, PATH: process.env.PATH } },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const words: Buffer[] = [];
    child.stdout.on("data", (piece: Buffer) => words.push(piece));
    child.stderr.on("data", (piece: Buffer) => words.push(piece));
    await new Promise((done) => child.once("close", done));
    return Buffer.concat(words).toString("utf8").trim();
  }

  async close(): Promise<void> {
    for (const server of this.#open) {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    }
    rmSync(this.#room, { recursive: true, force: true });
  }
}
