/**
 * The table of the local API against Appendix C of the plan, against the kernel's methods, and against the routes that really answer.
 * The server here is the real one; the only kernel is the one that the test starts when a route needs it.
 */
import { readFileSync } from "node:fs";
import { METHODS } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { type Entry, missingOf, TABLE } from "../src/table.ts";
import { renderApiGuide } from "../src/table-doc.ts";
import type { Capabilities, Envelope } from "../src/wire.ts";
import { type Answer, Browser, codeOf, NO_PORTS, send, serve } from "./support/web.ts";

const PLAN = readFileSync(new URL("../../../docs/PLAN.md", import.meta.url), "utf8");
const GUIDE = new URL("../../../docs/guides/API.md", import.meta.url);
const PREFIX = "/api/v1";

/** The routes that Appendix C names, as `METHOD /path`: its table of the contract, with every `{a,b}` and `GET/POST` expanded. */
function planRoutes(): string[] {
  const start = PLAN.indexOf("### Complete REST API Contract");
  const end = PLAN.indexOf("### Real-Time WebSocket", start);
  const rows = PLAN.slice(start, end)
    .split("\n")
    .filter((line) => line.startsWith("|"));
  const found: string[] = [];
  for (const row of rows) {
    const cells = row.split("|");
    const names = [...(cells[2] ?? "").matchAll(/`([A-Z/]+) (\/[^`]+)`/g)];
    // A query (`?q=`) is written in the plan, and it is no part of the route.
    for (const [, methods = "", path = ""] of names)
      for (const method of methods.split("/"))
        for (const expanded of expandBraces(path.split("?")[0] ?? path))
          found.push(`${method} ${expanded}`);
  }
  return found;
}

function expandBraces(path: string): string[] {
  const match = /\{([^}]*)\}/.exec(path);
  if (match === null) return [path];
  const [whole = "", inside = ""] = match;
  return inside.split(",").flatMap((part) => expandBraces(path.replace(whole, part.trim())));
}

/** A path with a sample for each name in it. A digest has to look like one. */
const sample = (path: string): string =>
  path.replace(/:(\w+)/g, (_, name: string) => (name === "sha256" ? "a".repeat(64) : "x"));

const keys = (entries: readonly Pick<Entry, "method" | "path">[]): string[] =>
  entries.map(({ method, path }) => `${method} ${path}`);

describe("Appendix C", () => {
  it("the table and Appendix C name the same routes, in both directions", () => {
    const plan = planRoutes();
    expect(plan.length).toBeGreaterThan(90);
    const inPlan = TABLE.filter((entry) => entry.inPlan !== false);
    const fromTable = keys(inPlan);
    expect(new Set(fromTable).size).toBe(fromTable.length);
    expect(new Set(plan).size).toBe(plan.length);
    expect(fromTable.filter((key) => !plan.includes(key))).toEqual([]);
    expect(plan.filter((key) => !fromTable.includes(key))).toEqual([]);
  });

  it("only the routes named here are beyond Appendix C: the files that a run itself wrote, the order of its changes, the name of a conversation that the person gives at the computer, the picture for a message, the session of the page, the capability list, the list of runs, what the requests of a run were for, the words that a run had no time to read, the device's redeem, the frame of a preview, the three changes of a note and of the index, the owner's budget, the table of the network, the folders of the home, the look of a fork from a turn, the view and the proposal and the yes of a scheduled job, what the lasting program does, the three of the first guide, the rule of a yes to all commands like one (read and given at this computer alone) and the list of what counts for good, what the folder of the project starts and the yes or the no to it (at this computer alone), the three of a paired phone (its status, its switch of away mode, and the change that a question is about), and the lines of the files that a question would change", () => {
    const beyond = keys(TABLE.filter((entry) => entry.inPlan === false));
    expect(beyond.sort()).toEqual(
      [
        "DELETE /api/v1/auth/session",
        "GET /api/v1/auth/session",
        "GET /api/v1/approvals/:id/always",
        "POST /api/v1/approvals/:id/always",
        "GET /api/v1/permissions",
        "GET /api/v1/folder",
        "POST /api/v1/folder",
        "GET /api/v1/approvals/:id/change",
        "GET /api/v1/approvals/:id/files",
        "GET /api/v1/budget",
        "GET /api/v1/capabilities",
        "GET /api/v1/costs",
        "GET /api/v1/record-numbers",
        "GET /api/v1/files/made",
        "GET /api/v1/files/order",
        "GET /api/v1/files/preview/:id",
        "GET /api/v1/first-guide",
        "GET /api/v1/providers/answering",
        "GET /api/v1/mobile/status",
        "POST /api/v1/mobile/away",
        "GET /api/v1/network",
        "GET /api/v1/storage",
        "GET /api/v1/voice",
        "POST /api/v1/pictures",
        "POST /api/v1/soul/count",
        "GET /api/v1/runs",
        "GET /api/v1/runs/:id/costs",
        "GET /api/v1/runs/:id/agents",
        "GET /api/v1/runs/:id/unread",
        "GET /api/v1/cron/view",
        "GET /api/v1/daemon",
        "POST /api/v1/cron/new",
        "POST /api/v1/cron/proposals",
        "GET /api/v1/sessions/:id/fork",
        "PUT /api/v1/sessions/:id/name",
        "POST /api/v1/devices/pair/redeem",
        "POST /api/v1/files/preview",
        "POST /api/v1/first-guide",
        "POST /api/v1/memory/notes/:id/correct",
        "POST /api/v1/memory/notes/:id/forget",
        "POST /api/v1/memory/rebuild",
        "POST /api/v1/runs/:id/unread/forget",
        "GET /api/v1/ability",
        "GET /api/v1/ability/levels",
        "GET /api/v1/brake",
        "POST /api/v1/brake/release",
        "GET /api/v1/restore/preview",
        "POST /api/v1/restore",
        "GET /api/v1/evolve/candidates/:id/bundle",
        "GET /api/v1/evolve/candidates/:id/change",
        "GET /api/v1/evolve/edits/:artifactId",
        "POST /api/v1/evolve/go-on",
      ].sort(),
    );
  });

  it("no route of the table answers that it is missing, except the ones named here, each with its reason", () => {
    // A route that answers `missing` says why, and what it waits for. Only the routes below may do so, and each with its reason. None does now.
    const NAMED: Readonly<Record<string, string>> = {};
    const key = (entry: Pick<Entry, "method" | "path">) => `${entry.method} ${entry.path}`;
    const answering = TABLE.filter((entry) => entry.missing !== null);
    const unnamed = answering.filter((entry) => NAMED[key(entry)] === undefined);
    expect(unnamed.map(key)).toEqual([]);
    for (const entry of answering)
      expect(entry.missing, key(entry)).toContain(NAMED[key(entry)] ?? "");
    const named = Object.keys(NAMED);
    expect(named.filter((name) => !answering.some((entry) => key(entry) === name))).toEqual([]);
  });

  it("every row of the table names who may call, what it answers and the kernel methods it uses", () => {
    for (const entry of TABLE) {
      const key = `${entry.method} ${entry.path}`;
      expect(entry.path.startsWith(PREFIX) || entry.path === "/metrics", key).toBe(true);
      expect(["public", "session", "local"], key).toContain(entry.who);
      expect(entry.answer.length, key).toBeGreaterThan(0);
      if (entry.missing === null && entry.via.length === 0)
        // The sign-in and the capability list do not ask the kernel: the session does the work itself.
        expect(
          entry.group === "auth" ||
            entry.path === `${PREFIX}/capabilities` ||
            entry.path === `${PREFIX}/health` ||
            // The counts are the server's own: it answers them without the kernel, and says nothing of a name, a path or a text.
            entry.path === "/metrics" ||
            // The numbers of the record come from the program that starts the server. The cleaner asks the system's line before it writes a
            // text, and a record number is written with its words, so the row needs the system and names no kernel method.
            entry.path === `${PREFIX}/record-numbers` ||
            // The text of a preview comes from the page and goes back to it. It says nothing that the page did not have.
            entry.path.startsWith(`${PREFIX}/files/preview`) ||
            // The setup of the person (models, providers, persona) is read and written by the command line's own functions, behind the
            // `site` port: no kernel method answers it, and the row says so by needing the port.
            entry.needs.includes("site") ||
            // The names of conversations are kept in files of this computer, behind the `names` port: no kernel method answers them.
            entry.needs.includes("names"),
          key,
        ).toBe(true);
      for (const method of entry.via)
        expect(Object.hasOwn(METHODS, method), `${key} names ${method}`).toBe(true);
      if (entry.missing !== null) expect(entry.missing.length, key).toBeGreaterThan(10);
    }
  });

  it("a route that a device may not reach is not marked mobile, and nothing local is", () => {
    for (const entry of TABLE) {
      if (entry.who === "local") expect(entry.mobile, `${entry.method} ${entry.path}`).toBe(false);
      if (entry.mobile) expect(entry.who, `${entry.method} ${entry.path}`).not.toBe("local");
    }
  });

  it("whoever reads the code of the messenger's pairing owns the account: only the whole person at this computer gets it or begins one", () => {
    const rows = TABLE.filter(({ path }) => path.startsWith(`${PREFIX}/gateways/whatsapp/`));
    expect(rows.map(({ method, who, scope, mobile }) => [method, who, scope, mobile])).toEqual([
      ["GET", "local", "person", false],
      ["POST", "local", "person", false],
    ]);
  });

  it("docs/guides/API.md is the text that the table makes", () => {
    expect(readFileSync(GUIDE, "utf8")).toBe(renderApiGuide());
  });
});

/** One request as the page sends it, with the cookie and the token of a signed-in browser. The path is the whole path. */
function ask(
  server: Parameters<typeof send>[0],
  browser: Browser,
  method: string,
  path: string,
  body?: unknown,
): Promise<Answer> {
  const headers = { cookie: browser.cookie, "x-csrf-token": browser.csrf };
  if (method === "GET") return send(server, method, path, headers);
  return send(
    server,
    method,
    path,
    { ...headers, origin: server.origin, "content-type": "application/json" },
    JSON.stringify(body ?? {}),
  );
}

describe("the routes", () => {
  it("every route answers, the built ones with data and the others with the reason", async () => {
    const server = await serve();
    const browser = await Browser.signIn(server);
    for (const entry of TABLE) {
      // Sign-out ends the session of this browser, so it is tried on its own in sessions.test.ts.
      if (
        entry.who === "public" ||
        (entry.method === "DELETE" && entry.path.endsWith("/auth/session"))
      )
        continue;
      const at = sample(entry.path);
      const answer = await ask(server, browser, entry.method, at, {});
      const key = `${entry.method} ${entry.path}`;
      const because = missingOf(entry, NO_PORTS);
      if (because !== null) {
        expect([key, answer.status, codeOf(answer)]).toEqual([key, 501, "ERR_UNAVAILABLE"]);
        expect(JSON.parse(answer.text).error.message).toBe(because);
      } else {
        // A built route answers with its own words. That every built row has a route is checked when the server starts.
        expect([key, answer.status]).not.toEqual([key, 501]);
        expect([key, codeOf(answer)]).not.toEqual([key, "ERR_UNAVAILABLE"]);
      }
    }
  });

  it("an address with a word that its row does not name, or with one of its words twice, is refused", async () => {
    const server = await serve();
    const browser = await Browser.signIn(server);
    for (const entry of TABLE) {
      if (entry.method !== "GET" || entry.who === "public") continue;
      if (missingOf(entry, NO_PORTS) !== null) continue;
      const [known] = entry.query;
      const wrong = ["projekt=x", ...(known === undefined ? [] : [`${known}=1&${known}=1`])];
      for (const words of wrong) {
        const at = `${sample(entry.path)}?${words}`;
        const said = await ask(server, browser, entry.method, at);
        expect([at, said.status, codeOf(said)]).toEqual([at, 400, "ERR_INVALID_REQUEST"]);
      }
    }
    // A change says everything in its body, so nothing of it stands in an address.
    const change = await ask(server, browser, "POST", "/api/v1/auth/ws-ticket?now=1", {});
    expect([change.status, codeOf(change)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    // Who is not signed in hears nothing about the words of an address.
    expect(codeOf(await send(server, "GET", "/api/v1/runs?projekt=x"))).toBe("ERR_SESSION");
  });

  it("capabilities list what is there and what is missing, with the reason", async () => {
    const server = await serve();
    const browser = await Browser.signIn(server);
    const found = await browser.read<Capabilities>("/capabilities");
    const built = TABLE.filter((entry) => missingOf(entry, NO_PORTS) === null).length;
    expect(found.available).toHaveLength(built);
    expect(found.unavailable).toHaveLength(TABLE.length - built);
    for (const line of found.unavailable) expect(line.reason.length, line.path).toBeGreaterThan(10);
    expect(found.available.map(({ path }) => path)).toContain("/api/v1/capabilities");
    const anonymous = await send(server, "GET", "/api/v1/capabilities");
    expect(codeOf(anonymous)).toBe("ERR_SESSION");
  });

  it("every answer is one envelope with a stable code, a safe message and a retry class", async () => {
    const server = await serve();
    const browser = await Browser.signIn(server);
    const good = await browser.get("/capabilities");
    const envelope = JSON.parse(good.text) as Envelope<Capabilities>;
    expect(Object.keys(envelope).sort()).toEqual(["data", "ok", "revision", "v"]);
    expect(envelope).toMatchObject({ v: 1, ok: true, revision: null });
    const refused = await send(server, "GET", "/api/v1/capabilities");
    const failure = JSON.parse(refused.text) as Envelope<never>;
    if (failure.ok) throw new Error("a refused request got data");
    expect(Object.keys(failure).sort()).toEqual(["error", "ok", "v"]);
    expect(failure.error.code).toMatch(/^ERR_[A-Z_]+$/);
    expect(["never", "safe", "after_reconcile"]).toContain(failure.error.retry);
    expect(failure.error.message).not.toMatch(/\/Users\/|\bat \w+ \(|\.ts:\d/);
  });

  it("a change without a command ID is refused before the kernel is asked, and so is one without its revision", async () => {
    const server = await serve();
    const browser = await Browser.signIn(server);
    const changes = TABLE.filter(
      (entry) => entry.command && missingOf(entry, NO_PORTS) === null && entry.method !== "GET",
    );
    // Without the system connection and the port for a message, the rows that need them are not in this list
    // (the stop of a session needs the system connection, and is refused without it in the list of routes above).
    expect(changes.map((entry) => `${entry.method} ${entry.path}`)).toEqual([
      "DELETE /api/v1/devices/:id",
      "POST /api/v1/away",
      "PUT /api/v1/killswitch",
      "POST /api/v1/runs",
      "POST /api/v1/runs/:id/cancel",
      "POST /api/v1/runs/:id/resume",
      "POST /api/v1/runs/:id/reconcile",
      "POST /api/v1/approvals/:id/always",
      "POST /api/v1/approvals/:id/approve",
      "POST /api/v1/approvals/:id/deny",
      "POST /api/v1/evolve/candidates/:id/approve",
      "POST /api/v1/evolve/candidates/:id/reject",
      "POST /api/v1/evolve/rollback/:artifactId",
      "POST /api/v1/organs/:id/enable",
      "POST /api/v1/organs/:id/disable",
      "POST /api/v1/secrets",
      "DELETE /api/v1/secrets/:name",
      "POST /api/v1/memory/probation/:id/approve",
      "POST /api/v1/memory/probation/:id/reject",
      "POST /api/v1/cron",
      "POST /api/v1/cron/:id/trigger",
      "POST /api/v1/cron/:id/pause",
      "POST /api/v1/cron/:id/resume",
      "PUT /api/v1/flags",
      "POST /api/v1/evolve/go-on",
      "POST /api/v1/brake/release",
      "POST /api/v1/restore",
      "PUT /api/v1/autopromote",
    ]);
    for (const entry of changes) {
      const at = entry.path.replace(/:\w+/g, "x");
      const bare = await ask(server, browser, entry.method, at, {});
      const key = `${entry.method} ${entry.path}`;
      expect([key, bare.status, codeOf(bare)]).toEqual([key, 400, "ERR_INVALID_REQUEST"]);
      if (entry.revision) {
        const noRevision = await ask(server, browser, entry.method, at, {
          command_id: "cmd-000001",
        });
        expect([key, noRevision.status, codeOf(noRevision)]).toEqual([
          key,
          400,
          "ERR_INVALID_REQUEST",
        ]);
      }
    }
  });

  it("a body with a field that is not known is refused with its route", async () => {
    const server = await serve();
    const browser = await Browser.signIn(server);
    const answer = await ask(server, browser, "POST", "/api/v1/runs", {
      command_id: "cmd-000002",
      goal: "x",
      mode: "ask",
      surprise: true,
    });
    expect([answer.status, codeOf(answer)]).toEqual([400, "ERR_INVALID_REQUEST"]);
  });
});

describe("no bench route", () => {
  // The plan names no bench route, and no kernel method or engine gives one, so the suite of a change is read from its decision.
  it("no row of the table has a path with bench in it", () => {
    expect(
      TABLE.filter((entry) => entry.path.includes("bench")).map((entry) => entry.path),
    ).toEqual([]);
  });
});
