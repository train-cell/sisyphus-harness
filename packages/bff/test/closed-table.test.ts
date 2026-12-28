/**
 * Every row of the table of the local API is closed to whoever is not signed in (plan §18 G:M7#1, Appendix C). The cases are made out of the
 * table itself, on both listeners, so a new route is in here without a word about it. Whoever is refused is refused before any kernel is
 * asked: the way to it counts who comes through.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { HomeOptions } from "../src/server.ts";
import { type Entry, TABLE } from "../src/table.ts";
import {
  homeSend,
  Phone,
  type TestCertificate,
  testCertificate,
  typeWords,
} from "./support/home.ts";
import { Lab } from "./support/lab.ts";
import { type Answer, Browser, codeOf, dataOf, type Headers, send } from "./support/web.ts";

/** The rows that answer somebody without a session, and why. A new one stands here only when somebody has written it here. */
const OPEN = [
  // That the server is there, and numbers of it without a name, a path or a text.
  "GET /api/v1/health",
  "GET /metrics",
  // The code of the terminal, and the four words of the pairing, are what somebody has instead of a session.
  "POST /api/v1/auth/session",
  "POST /api/v1/devices/pair/redeem",
  // The address of a preview is a secret of its own that is good once. The frame that asks for it has no cookie (preview.spec.ts).
  "GET /api/v1/files/preview/:id",
];
const JSON_TYPE = { "content-type": "application/json" };
const nameOf = ({ method, path }: Entry) => `${method} ${path}`;
/** A path with a sample for each name in it. A digest has to look like one. */
const at = ({ path }: Entry) =>
  path.replace(/:(\w+)/g, (_, name: string) => (name === "sha256" ? "a".repeat(64) : "x"));
const CLOSED = TABLE.filter(({ who, method }) => who !== "public" && method !== "WS");
const HERE = CLOSED.filter(({ homeOnly }) => !homeOnly);

let lab: Lab;
let certificate: TestCertificate;
let homeOptions: { readonly home: HomeOptions };
let asked = 0;

beforeAll(async () => {
  lab = await Lab.open();
  certificate = testCertificate();
  homeOptions = {
    home: { address: "127.0.0.1", port: 0, cert: certificate.cert, key: certificate.key },
  };
});
afterAll(() => lab.close());

/** The ports of the command, with a count of everybody who comes to the kernel through them. */
function counted() {
  const { openKernel, openSystem, openDevice, ...ports } = lab.ports;
  const count =
    <G extends unknown[], T>(open: (...given: G) => T) =>
    // watches: how often somebody asks for a way to the kernel. The way is the real one.
    (...given: G): T => {
      asked += 1;
      return open(...given);
    };
  if (openSystem === undefined || openDevice === undefined) throw new Error("the lab has both");
  return {
    ...ports,
    openKernel: count(openKernel),
    openSystem: count(openSystem),
    openDevice: count(openDevice),
  };
}

const bodyOf = ({ method }: Entry) =>
  method === "GET" ? undefined : JSON.stringify({ command_id: "closed-table-1" });

/** Each row with its answer to a caller, as `401 ERR_SESSION`, beside the rows that said something else. */
async function answers(
  rows: readonly Entry[],
  ask: (entry: Entry) => Promise<Answer>,
  wanted: string,
): Promise<readonly string[]> {
  const other: string[] = [];
  for (const entry of rows) {
    const answer = await ask(entry);
    const said = `${answer.status} ${answer.text.startsWith("{") ? codeOf(answer) : ""}`.trim();
    if (said !== wanted) other.push(`${nameOf(entry)}: ${said}`);
  }
  return other;
}

describe("the table", () => {
  it("answers nobody without a session but at the rows that are named here", () => {
    expect(
      TABLE.filter(({ who }) => who === "public")
        .map(nameOf)
        .sort(),
    ).toEqual([...OPEN].sort());
    expect(HERE.length).toBeGreaterThan(80);
  });
});

describe("the listener of this computer", () => {
  it("refuses every row to whoever has no session, an old one, one of another home or another key", async () => {
    const server = await lab.serve({ ports: counted() });
    const elsewhere = await lab.serve();
    const [mine, left, foreign] = [
      await Browser.signIn(server),
      await Browser.signIn(server),
      await Browser.signIn(elsewhere),
    ];
    expect((await left.change("DELETE", "/auth/session")).status).toBe(200);
    const port = new URL(server.origin).port;
    const callers: Readonly<Record<string, Headers>> = {
      nobody: { "x-csrf-token": mine.csrf },
      "a session that has ended": { cookie: left.cookie, "x-csrf-token": left.csrf },
      "a session of another home": { cookie: foreign.cookie, "x-csrf-token": foreign.csrf },
      "that session under the name of this one": {
        cookie: foreign.cookie.replace(/^session_\d+/, `session_${port}`),
        "x-csrf-token": foreign.csrf,
      },
      "a key that somebody made up": { cookie: `session_${port}=${"k".repeat(43)}` },
    };
    asked = 0;
    for (const [who, shown] of Object.entries(callers)) {
      const headers = { ...JSON_TYPE, origin: server.origin, ...shown };
      const other = await answers(
        HERE,
        (entry) => send(server, entry.method, at(entry), headers, bodyOf(entry)),
        "401 ERR_SESSION",
      );
      expect([who, other]).toEqual([who, []]);
    }
    expect(asked).toBe(0);
  });

  it("refuses every row to another page and under another name, also with a session that is good", async () => {
    const server = await lab.serve({ ports: counted() });
    const mine = await Browser.signIn(server);
    const shown = { ...JSON_TYPE, cookie: mine.cookie, "x-csrf-token": mine.csrf };
    const port = new URL(server.origin).port;
    asked = 0;
    const from = (headers: Headers) => (entry: Entry) =>
      send(server, entry.method, at(entry), { ...shown, ...headers }, bodyOf(entry));
    const page = { origin: "https://evil.example" };
    expect(await answers(HERE, from(page), "403 ERR_ORIGIN")).toEqual([]);
    const name = { origin: server.origin, host: `rebind.example:${port}` };
    expect(await answers(HERE, from(name), "421 ERR_HOST")).toEqual([]);
    // A change needs the word of its own page beside the cookie, which a browser sends by itself.
    const changes = HERE.filter(({ method }) => method !== "GET");
    const without = { origin: server.origin, "x-csrf-token": undefined };
    expect(await answers(changes, from(without), "403 ERR_CSRF")).toEqual([]);
    expect(asked).toBe(0);
  });
});

describe("the listener of the home network", () => {
  it("refuses every row to whoever is no phone of now, and has no other row", async () => {
    const server = await lab.serve({ ports: counted(), ...homeOptions });
    const elsewhere = await lab.serve(homeOptions);
    const [owner, other] = [await Browser.signIn(server), await Browser.signIn(elsewhere)];
    const pairs = async (at: typeof server, by: Browser) => {
      const { words } = dataOf<{ words: string }>(await by.post("/devices/pair", {}));
      return new Phone(at, certificate, await typeWords(at, certificate, words));
    };
    const [phone, gone, foreign] = [
      await pairs(server, owner),
      await pairs(server, owner),
      await pairs(elsewhere, other),
    ];
    const taken = await owner.change("DELETE", `/devices/${gone.id}`, {
      command_id: "closed-table-revoke",
    });
    expect(taken.status).toBeLessThan(300);
    const mobile = CLOSED.filter((entry) => entry.mobile);
    expect(mobile.length).toBeGreaterThan(15);
    const port = new URL(server.homeOrigin ?? "").port;
    const headers = { ...JSON_TYPE, origin: server.homeOrigin ?? "" };
    const bare =
      (shown: Readonly<Record<string, string>>) =>
      (entry: Entry): Promise<Answer> =>
        homeSend(
          server,
          certificate,
          entry.method,
          at(entry),
          { ...headers, ...shown },
          bodyOf(entry),
        );
    // The key of the page of this computer opens nothing here, and neither does the one of a phone of another home.
    const keyOf = (cookie: string) => `session_${port}=${cookie.split("=")[1]}`;
    asked = 0;
    const callers: Readonly<Record<string, (entry: Entry) => Promise<Answer>>> = {
      nobody: bare({}),
      "the browser of this computer": bare({
        cookie: keyOf(owner.cookie),
        "x-csrf-token": owner.csrf,
      }),
      "a phone that was taken back": (entry) =>
        gone.raw(entry.method, at(entry), {}, bodyOf(entry)),
      "a phone of another home": (entry) =>
        homeSend(
          server,
          certificate,
          entry.method,
          at(entry),
          { ...headers, cookie: keyOf(foreign.cookie), "x-csrf-token": foreign.csrf },
          bodyOf(entry),
        ),
    };
    for (const [who, ask] of Object.entries(callers))
      expect([who, await answers(mobile, ask, "401 ERR_SESSION")]).toEqual([who, []]);
    expect(asked).toBe(0);
    // What is not for a phone is not there for a phone that is good either.
    const local = HERE.filter((entry) => !entry.mobile);
    const asPhone = (entry: Entry) => phone.raw(entry.method, at(entry), {}, bodyOf(entry));
    expect(await answers(local, asPhone, "404 ERR_NOT_FOUND")).toEqual([]);
  });
});
