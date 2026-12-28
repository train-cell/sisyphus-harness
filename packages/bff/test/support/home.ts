/**
 * What the home-network listener tests need: a certificate made here by the openssl of the system (the program makes no authority of
 * its own), a request over HTTPS that trusts exactly that certificate, and a phone that was paired. The listener binds 127.0.0.1 in the
 * tests of the server, and a private address of this computer in the test of the command.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import type { WebServer } from "../../src/server.ts";
import { type Answer, dataOf } from "./web.ts";

export interface TestCertificate {
  readonly cert: string;
  readonly key: string;
}

/** Where the listener for the home network is. */
type Home = Pick<WebServer, "homeOrigin">;

/** A certificate for one address, made by the openssl of the system in a folder of its own, which is removed again. */
export function testCertificate(address = "127.0.0.1"): TestCertificate {
  const folder = mkdtempSync(join(tmpdir(), "harness-home-"));
  try {
    const cert = join(folder, "cert.pem");
    const key = join(folder, "key.pem");
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        // RSA, not P-256: the Chromium of the browser tests refuses a self-signed P-256 certificate with ERR_SSL_PROTOCOL_ERROR.
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        key,
        "-out",
        cert,
        "-days",
        "2",
        "-subj",
        `/CN=${address}`,
        "-addext",
        `subjectAltName=IP:${address}`,
      ],
      { stdio: "ignore" },
    );
    return { cert: readFileSync(cert, "utf8"), key: readFileSync(key, "utf8") };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The port of the home-network listener, from the origin that the server names. */
export const homePortOf = (server: Home): number => Number(homeUrl(server).port);

function homeUrl({ homeOrigin }: Home): URL {
  if (homeOrigin === null) throw new Error("this server has no home-network listener");
  return new URL(homeOrigin);
}

/** One request to the home-network listener over HTTPS, which trusts the certificate of the test and no other. */
export function homeSend(
  server: Home,
  certificate: TestCertificate,
  method: string,
  path: string,
  headers: Readonly<Record<string, string>> = {},
  body?: string | Buffer,
): Promise<Answer> {
  const { hostname: host, port } = homeUrl(server);
  const given: Record<string, string> = { ...headers };
  if (body !== undefined) given["content-length"] = String(Buffer.byteLength(body));
  return new Promise((done, fail) => {
    const sent = request(
      {
        ...{ host, port, method, path, headers: given, ca: certificate.cert, agent: false },
        // The certificate is the one of the address, whatever another `Host` in the headers claims.
        servername: "",
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          done({
            status: response.statusCode ?? 0,
            headers: response.headers,
            text: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        response.on("error", fail);
      },
    );
    sent.once("error", fail);
    if (body !== undefined) sent.write(body);
    sent.end();
  });
}

/** The first cookie of an answer, as `name=value`, and its attributes, as the server sent them. */
export function cookieOf(answer: Answer): { readonly pair: string; readonly attributes: string } {
  const [first = ""] = [answer.headers["set-cookie"] ?? ""].flat();
  const [pair = "", ...attributes] = first.split(";").map((part) => part.trim());
  return { pair, attributes: attributes.join("; ") };
}

const JSON_TYPE = { "content-type": "application/json" };

/** A device types the words of the owner at the home listener. */
export const typeWords = (
  server: Home,
  certificate: TestCertificate,
  words: string,
  name = "lab-phone",
): Promise<Answer> =>
  homeSend(
    server,
    certificate,
    "POST",
    "/api/v1/devices/pair/redeem",
    { ...JSON_TYPE, origin: server.homeOrigin ?? "" },
    JSON.stringify({ words, name }),
  );

/** A phone with a session of its own. Everything that it asks goes over HTTPS to the home listener. */
export class Phone {
  readonly id: string;
  /** What this phone shows, for a test that shows it at another door. */
  readonly cookie: string;
  readonly csrf: string;
  readonly #server: Home;
  readonly #certificate: TestCertificate;
  readonly #shown: Readonly<Record<string, string>>;

  constructor(server: Home, certificate: TestCertificate, paired: Answer) {
    const { device, csrf_token } = dataOf<{
      device: { device_id: string };
      csrf_token: string;
    }>(paired);
    this.id = device.device_id;
    this.cookie = cookieOf(paired).pair;
    this.csrf = csrf_token;
    this.#server = server;
    this.#certificate = certificate;
    this.#shown = {
      cookie: this.cookie,
      "x-csrf-token": this.csrf,
      origin: server.homeOrigin ?? "",
    };
  }

  ask(method: string, path: string, body?: unknown): Promise<Answer> {
    return homeSend(
      this.#server,
      this.#certificate,
      method,
      `/api/v1${path}`,
      { ...JSON_TYPE, ...this.#shown },
      body === undefined ? undefined : JSON.stringify(body),
    );
  }

  async read<T>(path: string): Promise<T> {
    return dataOf<T>(await this.ask("GET", path));
  }

  /** The path exactly as it is written, with everything that the phone shows; `changed` says something else in its place. */
  raw(
    method: string,
    path: string,
    changed: Readonly<Record<string, string>> = {},
    body?: string,
  ): Promise<Answer> {
    const shown = { ...JSON_TYPE, ...this.#shown, ...changed };
    return homeSend(this.#server, this.#certificate, method, path, shown, body);
  }

  /** Follows a run over a WebSocket, with a ticket of this phone. `text` is what came so far. */
  async follow(runId: string): Promise<{ text(): string; close(): void }> {
    const { ticket } = dataOf<{ ticket: string }>(await this.ask("POST", "/auth/ws-ticket", {}));
    const { host } = homeUrl(this.#server);
    const socket = new WebSocket(`wss://${host}/ws/v1/stream`, ["stream.v1", `ticket.${ticket}`], {
      ca: this.#certificate.cert,
      origin: this.#server.homeOrigin ?? "",
    });
    let text = "";
    socket.on("message", (bytes) => {
      text += String(bytes);
    });
    await new Promise((done, fail) => {
      socket.once("open", done);
      socket.once("error", fail);
    });
    socket.send(JSON.stringify({ type: "follow", run_id: runId, after: 0 }));
    return { text: () => text, close: () => socket.close() };
  }

  /** Holds a stream open. `ended` is done when the server closes it, and `text` is what came so far. */
  open(
    path: string,
  ): Promise<{ status: number; ended: Promise<void>; text(): string; close(): void }> {
    const { hostname: host, port } = homeUrl(this.#server);
    return new Promise((done, fail) => {
      const sent = request(
        {
          ...{ host, port, path: `/api/v1${path}`, ca: this.#certificate.cert, agent: false },
          headers: { ...this.#shown, accept: "text/event-stream" },
        },
        (response) => {
          let text = "";
          response.on("data", (piece: Buffer) => {
            text += piece.toString("utf8");
          });
          const ended = new Promise<void>((over) => response.once("close", over));
          done({
            ...{ status: response.statusCode ?? 0, ended, text: () => text },
            close: () => response.destroy(),
          });
        },
      );
      sent.once("error", fail);
      sent.end();
    });
  }
}

/** Whether something is done within so long. */
export const isDoneWithin = async (ms: number, what: Promise<unknown>): Promise<boolean> => {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((done) => {
    timer = setTimeout(done, ms, false);
  });
  try {
    return await Promise.race([what.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
};
