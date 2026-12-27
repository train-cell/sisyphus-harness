/**
 * The world outside for the tests of the browser: one server on 127.0.0.1 with as many names as a test wants (stands in: the internet, which
 * a test may not reach). Only the resolver that the door gets here knows these names. So a page that comes proves that Chromium went through
 * the door, and what the resolver was asked is all that anybody wanted to know outside.
 */
import { execFile } from "node:child_process";
import { createSocket } from "node:dgram";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";

export interface Seen {
  readonly host: string;
  readonly path: string;
  readonly method: string;
  readonly cookie: string;
}

export type Page = (request: IncomingMessage, response: ServerResponse) => void;

export interface World {
  readonly port: number;
  readonly seen: Seen[];
  /** Every name that somebody wanted to have resolved, in order. */
  readonly asked: string[];
  /** The address of a page. A name without a dot gets the end that every name of this world has. */
  at(name: string, path?: string): string;
  resolve(host: string): Promise<readonly string[]>;
  /** What the name stands for from now on, one answer after the other. The last one stays. */
  stands(name: string, ...answers: readonly (readonly string[])[]): void;
  close(): Promise<void>;
}

export const html = (response: ServerResponse, body: string): void => {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(`<!doctype html><meta charset="utf-8">${body}`);
};

export async function worldWith(pages: Readonly<Record<string, Page>>): Promise<World> {
  const seen: Seen[] = [];
  const asked: string[] = [];
  const names = new Map<string, (readonly string[])[]>();
  const server = createServer((request, response) => {
    const { host = "", cookie = "" } = request.headers;
    const path = request.url ?? "/";
    seen.push({ host, path, cookie, method: request.method ?? "" });
    const page = pages[path.split("?")[0] ?? ""];
    if (page !== undefined) return page(request, response);
    response.writeHead(404, { "content-length": 0 }).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return {
    ...{ port, seen, asked },
    at: (name, path = "/") =>
      `http://${/[.]|^localhost$/.test(name) ? name : `${name}.example`}:${port}${path}`,
    async resolve(host) {
      asked.push(host);
      const answers = names.get(host);
      if (answers === undefined) return /[.]example$|^localhost$/.test(host) ? ["127.0.0.1"] : [];
      return (answers.length > 1 ? answers.shift() : answers[0]) ?? [];
    },
    stands: (name, ...answers) => void names.set(name, [...answers]),
    close() {
      server.closeAllConnections();
      return new Promise((done) => server.close(() => done()));
    },
  };
}

export interface Ear {
  readonly port: number;
  readonly packets: number;
  close(): void;
}

/** Hears everything that comes to it without a connection. No door of ours takes such a thing. */
export async function earForUdp(): Promise<Ear> {
  const socket = createSocket("udp4");
  let packets = 0;
  socket.on("message", () => {
    packets += 1;
  });
  await new Promise<void>((done) => socket.bind(0, "127.0.0.1", done));
  return {
    port: socket.address().port,
    get packets() {
      return packets;
    },
    close: () => socket.close(),
  };
}

export interface Program {
  readonly pid: number;
  readonly group: number;
  readonly command: string;
}

/** The programs of one browser: the one that has this profile, and everybody in its group. */
export async function programsOf(profile: string): Promise<readonly Program[]> {
  const { stdout } = await promisify(execFile)("/bin/ps", ["-axo", "pid=,pgid=,command="], {
    maxBuffer: 64 << 20,
  });
  const all = stdout.split("\n").flatMap((line) => {
    const [, pid, group, command] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
    return command === undefined ? [] : [{ pid: Number(pid), group: Number(group), command }];
  });
  const groups = new Set(
    all
      .filter(({ command }) => command.includes(`--user-data-dir=${profile}`))
      .map((one) => one.group),
  );
  return all.filter(({ group }) => groups.has(group));
}
