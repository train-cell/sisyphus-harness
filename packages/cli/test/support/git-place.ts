/**
 * A place that others would reach by https: a repository of git on the disk of the test, behind the program of git that serves one
 * (`git http-backend`), with a certificate that the test makes. Nothing of it leaves this computer.
 */
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { testCertificate } from "../../../bff/test/support/home.ts";

type Answer = (request: IncomingMessage, response: ServerResponse) => boolean;

export class GitPlace {
  readonly cert: string;
  /** What was asked, in the order in which it came. */
  readonly asked: string[] = [];
  /** The test answers in the place of git when this says true. */
  instead: Answer = () => false;
  readonly #folder: string;
  readonly #server: Server;

  private constructor(folder: string, server: Server, cert: string) {
    [this.#folder, this.#server, this.cert] = [folder, server, cert];
  }

  static async open(): Promise<GitPlace> {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "git-place-")));
    const { cert, key } = testCertificate("127.0.0.1");
    const server = createServer({ cert, key });
    const place = new GitPlace(folder, server, cert);
    server.on("request", (request, response) => {
      place.asked.push(`${request.method} ${request.url}`);
      if (!place.instead(request, response)) place.#serve(request, response);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    mkdirSync(place.work);
    place.git("init", "--quiet", "-b", "main");
    place.git("config", "uploadpack.allowReachableSHA1InWant", "true");
    return place;
  }

  get host(): string {
    return `127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }
  get address(): string {
    return `https://${this.host}/hub/.git`;
  }
  /** Where whoever owns the place writes its files. */
  get work(): string {
    return join(this.#folder, "hub");
  }

  git(...words: string[]): string {
    const who = ["-c", "user.name=t", "-c", "user.email=t", "-c", "commit.gpgSign=false"];
    return execFileSync("git", ["-C", this.work, ...who, ...words], { encoding: "utf8" }).trim();
  }

  /** The files are all that lies there from now on. Gives the commit. */
  holds(files: Readonly<Record<string, string | Uint8Array>>, tag?: string): string {
    for (const name of readdirSync(this.work))
      if (name !== ".git") rmSync(join(this.work, name), { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(dirname(join(this.work, name)), { recursive: true });
      writeFileSync(join(this.work, name), content);
      if (name.endsWith(".sh")) chmodSync(join(this.work, name), 0o755);
    }
    return this.commit(tag);
  }

  commit(tag?: string): string {
    this.git("add", "--all");
    this.git("commit", "--quiet", "--allow-empty", "--message", "one more");
    if (tag !== undefined) this.git("tag", "--annotate", "--message", tag, tag);
    return this.git("rev-parse", "HEAD");
  }

  /** One more commit with a link in it. */
  link(to: string, name: string): string {
    symlinkSync(to, join(this.work, name));
    return this.commit();
  }

  /** A commit with a folder that git itself would not write. */
  odd(lines: readonly string[]): string {
    const tree = execFileSync("git", ["-C", this.work, "mktree"], {
      input: `${lines.join("\n")}\n`,
      encoding: "utf8",
    }).trim();
    return this.git("commit-tree", "-m", "odd", tree);
  }

  /** One request, as a web server hands it to a program (CGI). */
  #serve(request: IncomingMessage, response: ServerResponse): void {
    const { pathname, search } = new URL(request.url ?? "/", "https://place.example");
    const child = spawn("git", ["http-backend"], {
      stdio: ["pipe", "pipe", "ignore"],
      env: {
        ...{ PATH: process.env.PATH, GIT_PROJECT_ROOT: this.#folder, GIT_HTTP_EXPORT_ALL: "1" },
        ...{ PATH_INFO: pathname, QUERY_STRING: search.slice(1), REMOTE_ADDR: "127.0.0.1" },
        REQUEST_METHOD: request.method,
        CONTENT_TYPE: request.headers["content-type"] ?? "",
        HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "",
        GIT_PROTOCOL: String(request.headers["git-protocol"] ?? ""),
      },
    });
    request.pipe(child.stdin);
    // intentionally ignored: git ends before it has read everything when it says no, and its answer says so
    child.stdin.on("error", () => undefined);
    const pieces: Buffer[] = [];
    child.stdout.on("data", (piece: Buffer) => pieces.push(piece));
    child.once("close", () => {
      const said = Buffer.concat(pieces);
      const end = said.indexOf("\r\n\r\n");
      for (const line of said.subarray(0, end).toString("latin1").split("\r\n")) {
        const [name = "", value = ""] = line.split(/:\s*/u);
        if (name === "Status") response.statusCode = Number(value.slice(0, 3));
        else if (name !== "") response.setHeader(name, value);
      }
      response.end(said.subarray(end + 4));
    });
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((done) => this.#server.close(done));
    rmSync(this.#folder, { recursive: true, force: true });
  }
}
