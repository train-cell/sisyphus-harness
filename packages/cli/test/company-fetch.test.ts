/**
 * How a message to a server of tools leaves this program behind the proxy of a company (`config/network.json`). The site, its certificate and
 * the proxy are made by the test on this computer. The guard of the tests stops whoever would go to the address outside by itself.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, RequestListener } from "node:http";
import { createServer as createSecure } from "node:https";
import { createServer as createTcp } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { testCertificate } from "../../bff/test/support/home.ts";
import { closeProxies, listening, proxyTo } from "../../browser/test/support/proxy.ts";
import { companyFetch } from "../src/work/company-fetch.ts";

const OUTSIDE = [93, 184, 215, 14].join(".");
const URL_THERE = `https://${OUTSIDE}/mcp?a=1`;
let home: string;
let made: ReturnType<typeof testCertificate>;

const network = (file: unknown) =>
  writeFileSync(join(home, "config", "network.json"), JSON.stringify(file), { mode: 0o600 });

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "company-fetch-"));
  mkdirSync(join(home, "config"));
  made = testCertificate(OUTSIDE);
  writeFileSync(join(home, "config", "company.pem"), made.cert, { mode: 0o644 });
});
afterEach(closeProxies);
afterAll(() => rmSync(home, { recursive: true, force: true }));

async function behindProxy(answer: RequestListener, says?: string, more: object = {}) {
  const port = await listening(createSecure({ cert: made.cert, key: made.key }, answer));
  const { heard, proxy } = await proxyTo(port, says);
  network({
    ...{ proxy: `http://${proxy.host}:${proxy.port}`, certificates: "company.pem" },
    ...more,
  });
  return { heard, port };
}

async function bodyOf(request: IncomingMessage): Promise<string> {
  const pieces: Buffer[] = [];
  for await (const piece of request) pieces.push(piece as Buffer);
  return Buffer.concat(pieces).toString("utf8");
}

it("carries a message through the proxy, which hears the host alone, and brings the answer back", async () => {
  const got: unknown[] = [];
  const { heard } = await behindProxy(async (request, response) => {
    const { method, url, headers } = request;
    got.push([method, url, headers.host, headers["mcp-session-id"], headers["content-type"]]);
    got.push(await bodyOf(request));
    response.writeHead(201, { "content-type": "application/json", "x-more": "ναι".length });
    response.end('{"τιμή":42}');
  });
  const response = await companyFetch(home)(URL_THERE, {
    method: "POST",
    headers: { "content-type": "application/json", "mcp-session-id": "s1" },
    body: '{"ερώτηση":1}',
  });
  expect([response.status, response.headers.get("x-more")]).toEqual([201, "3"]);
  await expect(response.json()).resolves.toEqual({ τιμή: 42 });
  expect(got).toEqual([["POST", "/mcp?a=1", OUTSIDE, "s1", "application/json"], '{"ερώτηση":1}']);
  expect(heard).toEqual([`CONNECT ${OUTSIDE}:443 HTTP/1.1\r\nHost: ${OUTSIDE}:443\r\n\r\n`]);
});

it("gives each piece of a stream when it comes, and ends it when nobody wants it any more", async () => {
  const closed = Promise.withResolvers<void>();
  await behindProxy((_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write("data: 1\n\n");
    response.once("close", closed.resolve);
  });
  const stop = new AbortController();
  const response = await companyFetch(home)(URL_THERE, { signal: stop.signal });
  const reader = response.body?.getReader();
  const first = await reader?.read();
  expect(new TextDecoder().decode(first?.value)).toBe("data: 1\n\n");
  stop.abort();
  await expect(reader?.read()).rejects.toThrow();
  await closed.promise;
});

it("follows no redirect, and an answer without a body has none", async () => {
  const seen: string[] = [];
  await behindProxy((request, response) => {
    seen.push(request.url ?? "");
    response.writeHead(request.method === "DELETE" ? 204 : 302, { location: "/other" }).end();
  });
  const send = companyFetch(home);
  const moved = await send(URL_THERE, { redirect: "manual" });
  expect([moved.status, moved.headers.get("location")]).toEqual([302, "/other"]);
  const gone = await send(URL_THERE, { method: "DELETE" });
  expect([gone.status, gone.body]).toEqual([204, null]);
  expect(seen).toEqual(["/mcp?a=1", "/mcp?a=1"]);
});

it("believes a certificate of the company and no other one, also from behind the proxy", async () => {
  const port = await listening(
    createSecure(testCertificate("127.0.0.2"), (_request, response) => response.end("no")),
  );
  const { proxy } = await proxyTo(port);
  const address = `http://${proxy.host}:${proxy.port}`;
  // Signed by somebody else, for another address.
  network({ proxy: address, certificates: "company.pem" });
  await expect(companyFetch(home)(URL_THERE)).rejects.toThrow(/certificate/i);
  const own = await listening(
    createSecure({ cert: made.cert, key: made.key }, (_request, response) => response.end("yes")),
  );
  const there = await proxyTo(own);
  network({ proxy: `http://${there.proxy.host}:${there.proxy.port}` });
  await expect(companyFetch(home)(URL_THERE)).rejects.toThrow(
    /self-signed|SELF_SIGNED|certificate/i,
  );
});

it("goes nowhere when the proxy says no, wants a password, is not there, or when the file is wrong", async () => {
  const seen: string[] = [];
  const site: RequestListener = (request, response) => {
    seen.push(request.url ?? "");
    response.end();
  };
  const send = companyFetch(home);
  await behindProxy(site, "HTTP/1.1 403 Forbidden\r\n\r\n");
  await expect(send(URL_THERE)).rejects.toThrow(/proxy.*opens no way there.*403/);
  const { heard } = await behindProxy(site, undefined, { user: "me", password_key: "corp-proxy" });
  await expect(send(URL_THERE)).rejects.toThrow(/wants a password.*only the kernel/);
  expect(heard).toEqual([]);
  network({ proxy: "http://127.0.0.1:9" });
  await expect(send(URL_THERE)).rejects.toThrow(/proxy.*does not answer/);
  network({ proxy: "nowhere" });
  await expect(send(URL_THERE)).rejects.toThrow(/config\/network\.json cannot be read/);
  // What is on this computer needs none of it.
  const port = await listening(
    (await import("node:http")).createServer((_request, response) => response.end("εδώ")),
  );
  const near = await send(`http://127.0.0.1:${port}/`);
  await expect(near.text()).resolves.toBe("εδώ");
  await expect(send("http://tools.example/mcp")).rejects.toThrow(/needs https/);
  expect(seen).toEqual([]);
});

it("does not wait for a proxy that never answers", async () => {
  // It says a letter now and then, so no silence ends the connection.
  const slow = await listening(
    createTcp((client) => {
      client.write("HTTP/1.1 200 OK\r\nx: ");
      const timer = setInterval(() => client.write("a"), 50);
      client.once("close", () => clearInterval(timer));
    }),
  );
  network({ proxy: `http://127.0.0.1:${slow}` });
  const began = performance.now();
  await expect(companyFetch(home, 300)(URL_THERE)).rejects.toThrow(/opens no way there/);
  const stop = AbortSignal.timeout(300);
  await expect(companyFetch(home, 60_000)(URL_THERE, { signal: stop })).rejects.toMatchObject({
    name: "TimeoutError",
  });
  expect(performance.now() - began).toBeLessThan(30_000);
});
