/**
 * The one writer of the answers (plan Appendix B): it asks the redactor of the kernel for every text of an answer and shows nothing when it
 * cannot. What each row of the table shows is in `packages/cli/test/web/secrets.test.ts`, and the streams are in `secret-streams.test.ts`.
 */

import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Cleaner } from "../src/clean.ts";
import { Commands } from "../src/commands.ts";
import { ApiError } from "../src/errors.ts";
import { InTurn } from "../src/in-turn.ts";
import { Limits } from "../src/limits.ts";
import { Metrics } from "../src/metrics.ts";
import { Pairings } from "../src/pairing.ts";
import { type App, openRoute, type Request, route, type Server } from "../src/routes/web.ts";
import { KernelLine, Sessions } from "../src/sessions.ts";
import { Places } from "../src/stream/places.ts";
import { CSRF_HEADER } from "../src/wire.ts";
import { Lab } from "./support/lab.ts";
import { ALL, Browser, codeOf, dataOf, NO_PORTS } from "./support/web.ts";

const WORD = "korydallos-7741-amvrosia-93";
let lab: Lab;
let line: KernelLine;
let calls: string[];
beforeAll(async () => {
  lab = await Lab.open();
  await lab.at.owner.call("trust.secret_set", { name: "probe", value: WORD });
  line = new KernelLine(async () => {
    const client = await lab.ports.openSystem?.();
    if (client === undefined) throw new Error("the lab has a system connection");
    const { call } = client;
    // watches: how often the kernel is asked for one answer
    client.call = ((method, params, options) => {
      calls.push(method);
      return call.call(client, method, params, options);
    }) as typeof call;
    return client;
  });
}, 60_000);
afterAll(async () => {
  line.close();
  await lab.close();
});

describe("the texts of an answer", () => {
  it("are asked for once, whatever number there is of them", async () => {
    calls = [];
    const items = Array.from({ length: 5_000 }, (_, at) => ({ id: `item-${at}-long`, name: WORD }));
    const { value, isChanged } = await new Cleaner(line).value({ items });
    expect(calls).toEqual(["trust.redact_many"]);
    expect(isChanged).toBe(true);
    expect(value).toEqual({ items: items.map((one) => ({ ...one, name: "***" })) });
  });

  it("are asked for in parts when they are more than the kernel takes at once", async () => {
    calls = [];
    // Each sign is an escape of six on its way, so these are far more than one line to the kernel.
    const texts = Array.from({ length: 4 }, (_, at) => `${at}${"\u0001".repeat(300_000)} ${WORD}`);
    const { value } = await new Cleaner(line).value(texts);
    expect(calls.length).toBeGreaterThan(1);
    expect(value).toEqual(texts.map((text) => text.replace(WORD, "***")));
  });

  it("are left alone when there is nothing in them, and nobody is asked about a number", async () => {
    calls = [];
    const plain = { a: 1, b: null, c: [true, "short"], d: { e: 0.5 } };
    const { value, isChanged } = await new Cleaner(line).value(plain);
    expect([value, isChanged, calls]).toEqual([plain, false, []]);
    const same = { "ένα κείμενο": "χωρίς μυστικό εδώ" };
    expect((await new Cleaner(line).value(same)).value).toBe(same);
  });

  it("two names that look the same without the secret stay two", async () => {
    const { value } = await new Cleaner(line).value({ [WORD]: 1, "***": 2 });
    expect(Object.values(value as object).sort()).toEqual([1, 2]);
    expect(JSON.stringify(value)).not.toContain(WORD);
  });

  it("a name that every object has already is a name like any other", async () => {
    const given = JSON.parse(`{"__proto__": {"says": "${WORD}"}, "constructor": "${WORD}"}`);
    const { value } = await new Cleaner(line).value(given);
    expect(JSON.stringify(value)).toBe('{"__proto__":{"says":"***"},"constructor":"***"}');
  });
});

describe("a route that gives an answer of its own", () => {
  it.each([true, false])(
    "is refused, so a new one cannot forget the writer (public: %s)",
    async (isPublic) => {
      const now = Date.now;
      const sessions = new Sessions({ openKernel: NO_PORTS.openKernel, now });
      const { key, session } = sessions.begin(sessions.code(ALL));
      const app: App = new Hono();
      app.onError((error, c) => c.text(error.message, 500));
      const server: Server = {
        ...{
          ports: { ...NO_PORTS, hasHome: false },
          homeOrigin: () => null,
          system: null,
          cleaner: new Cleaner(null),
          now,
        },
        ...{
          sessions,
          commands: new Commands(),
          awayTurns: new InTurn(),
          places: new Places(),
          pairings: new Pairings(now),
        },
        ...{ limits: new Limits(now), metrics: new Metrics(), cookie: () => "own", home: false },
        ...{ secure: false, registered: new Set(), onSignIn: () => undefined },
      };
      const raw = (c: Request) => Promise.resolve(c.json({ says: WORD }));
      const path = isPublic ? "/api/v1/health" : "/api/v1/killswitch";
      if (isPublic) openRoute(app, server, "GET", path, raw);
      else route(app, server, "GET", path, raw);
      const headers = { cookie: `own=${key}`, [CSRF_HEADER]: session.csrf };
      const answer = await app.request(path, { headers });
      expect(answer.status).toBe(500);
      expect(await answer.text()).not.toContain(WORD);
      sessions.close();
    },
  );
});

describe("without the kernel", () => {
  const nobody = new Cleaner(null);
  it("no text is shown", async () => {
    await expect(nobody.value({ text: "λίγα λόγια" })).rejects.toMatchObject({
      status: 503,
      code: "ERR_UNAVAILABLE",
    });
  });

  it("a failure keeps its code and says nothing of what it was about", async () => {
    const error = new ApiError(404, "ERR_NOT_FOUND", `there is no ${WORD}`);
    const { status, code, message } = await nobody.failure(error);
    expect([status, code]).toEqual([404, "ERR_NOT_FOUND"]);
    expect(message).not.toContain(WORD);
  });

  it("a page hears so, also when it signs in, and how the server is can be asked all the same", async () => {
    const { openSystem: _none, ...ports } = lab.ports;
    const project = { id: "demo", name: "ένα έργο", branch: async () => "main" };
    const begin = lab.begin;
    const server = await lab.serve({ ports: { ...ports, project, begin } });
    const refused = await Browser.signIn(server).catch((error: Error) => error.message);
    expect(refused).toBe("503 ERR_UNAVAILABLE");
    const bare = await Browser.signIn(await lab.serve({ ports }));
    const runs = await bare.get("/runs");
    expect([runs.status, codeOf(runs)]).toEqual([503, "ERR_UNAVAILABLE"]);
    expect(dataOf(await bare.get("/health"))).toMatchObject({ status: "ok" });
  });
});
