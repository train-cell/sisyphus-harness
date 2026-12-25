/**
 * What the home-network listener tests need: a certificate made here by the openssl of the system (the program makes no authority of
 * its own), and a request over HTTPS that trusts exactly that certificate. The listener binds 127.0.0.1 in the tests.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebServer } from "../../src/server.ts";
import type { Answer } from "./web.ts";

export interface TestCertificate {
  readonly cert: string;
  readonly key: string;
}

/** A certificate for 127.0.0.1, made by the openssl of the system in a folder of its own, which is removed again. */
export function testCertificate(): TestCertificate {
  const folder = mkdtempSync(join(tmpdir(), "harness-home-"));
  try {
    const cert = join(folder, "cert.pem");
    const key = join(folder, "key.pem");
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:P-256",
        "-nodes",
        "-keyout",
        key,
        "-out",
        cert,
        "-days",
        "2",
        "-subj",
        "/CN=127.0.0.1",
        "-addext",
        "subjectAltName=IP:127.0.0.1",
      ],
      { stdio: "ignore" },
    );
    return { cert: readFileSync(cert, "utf8"), key: readFileSync(key, "utf8") };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The port of the home-network listener, from the origin that the server names. */
export function homePortOf(server: WebServer): number {
  if (server.homeOrigin === null) throw new Error("this server has no home-network listener");
  return Number(new URL(server.homeOrigin).port);
}

/** One request to the home-network listener over HTTPS, which trusts the certificate of the test and no other. */
export function homeSend(
  server: WebServer,
  certificate: TestCertificate,
  method: string,
  path: string,
  headers: Readonly<Record<string, string>> = {},
  body?: string | Buffer,
): Promise<Answer> {
  const port = homePortOf(server);
  const given: Record<string, string> = { ...headers };
  if (body !== undefined) given["content-length"] = String(Buffer.byteLength(body));
  return new Promise((done, fail) => {
    const sent = request(
      { host: "127.0.0.1", port, method, path, headers: given, ca: certificate.cert, agent: false },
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
