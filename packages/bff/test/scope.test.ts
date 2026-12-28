/**
 * A session for some projects (`web --project`) sees and changes only what its projects own. Each row of the table says whom it is for
 * (its scope): a "person" row is refused to such a session in the router; a "project" row answers nothing of a project that is not its
 * own; an "open" row needs no project. The walk is over every row of the table, against a real kernel with a session of another
 * project, so a new row without a scope does not load at all.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Entry, TABLE } from "../src/table.ts";
import { Lab } from "./support/lab.ts";
import { Browser, codeOf } from "./support/web.ts";

const OWN = { projects: new Set(["other"]) };
const PROJECT = "demo";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

/** What the other project has: a session, and a run whose spans have the same ID. */
const RUN = "run-of-the-other-project";

/** The path with each parameter filled: the session or the run of the other project where one is asked for, and a name that is nobody's otherwise. */
function concrete(entry: Entry, elsewhere: string): string {
  return entry.path
    .replace("/api/v1", "")
    .replace("/sessions/:id", `/sessions/${elsewhere}`)
    .replace("/runs/:id", `/runs/${RUN}`)
    .replace(":traceId", RUN)
    .replace(":turn", "0")
    .replace(":sha256", "0".repeat(64))
    .replace(":artifactId", "artifact-none-1")
    .replace(":name", "name-none-1")
    .replace(/:\w+/g, "none-id-1");
}

describe("the export of traces to a collector", () => {
  // The question of `trace export` is asked at the terminal. A page, a paired phone or a tab of somebody else has no way to it.
  it("has no row: no route names a method of it, and none is called like it", () => {
    const rows = TABLE.map(({ method, path, via }) => `${method} ${path} ${via.join(" ")}`);
    expect(rows.some((row) => row.includes("ledger.query_trace"))).toBe(true);
    expect(rows.filter((row) => /trace\.export|telemetry|otlp|collector/i.test(row))).toEqual([]);
  });

  it("is called nowhere in the server and nowhere in the page", () => {
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    const files = ["packages/bff/src", "apps/web/src", "packages/gateways/src"].flatMap((folder) =>
      readdirSync(join(root, folder), { recursive: true, encoding: "utf8" })
        .filter((name) => /\.tsx?$/.test(name))
        .map((name) => join(folder, name)),
    );
    expect(files.length).toBeGreaterThan(100);
    const naming = files.filter((name) =>
      readFileSync(join(root, name), "utf8").includes("trace.export"),
    );
    expect(naming).toEqual([]);
  });
});

describe("a session for some projects", () => {
  it("reaches nothing of what the harness changes in itself: each of these rows is for the whole person", () => {
    const rows = TABLE.filter(({ group }) => group === "evolution");
    expect(rows.length).toBeGreaterThan(20);
    for (const { method, path, scope } of rows)
      expect([method, path, scope]).toEqual([method, path, "person"]);
  });

  it("is refused every row of the whole person, and sees and changes nothing of another project in the rows of the projects", async () => {
    const { session_id: elsewhere } = await lab.at.system.call("ledger.session_create", {
      surface: "studio",
      mode: "ask",
      model_profile: "replay",
      project_id: PROJECT,
    });
    await lab.run(RUN, PROJECT);
    const server = await lab.serve({
      ports: {
        ...lab.ports,
        project: { id: PROJECT, name: PROJECT, branch: async () => "main" },
        // stands in: the readings of the program that starts the server. They ask nobody who may see the answer: the route has done that.
        costsOf: async (run_id) => ({ run_id }) as never,
        agentsOf: async () => ({ agents: [], more: 0 }),
        talk: { unread: async () => [], compact: async () => {} } as never,
        // stands in: the same program, which would give what it has of any conversation that it is asked for.
        forks: {
          look: async () => ({ words: elsewhere }) as never,
          withFiles: async () => ({}) as never,
          carry: async () => undefined,
        },
      },
    });
    const browser = await Browser.signIn(server, OWN);
    const refused: string[] = [];
    const scoped: string[] = [];
    for (const entry of TABLE) {
      if (entry.who === "public") continue;
      const key = `${entry.method} ${entry.path}`;
      const path = concrete(entry, elsewhere);
      const body =
        entry.method === "POST" && entry.path === "/api/v1/runs"
          ? { command_id: "scope-run-1", goal: "probe", mode: "ask" }
          : { command_id: "scope-probe-1" };
      // Ending the caller's own session would end the walk's: that row runs on a session of its own.
      const actor =
        entry.method === "DELETE" && entry.path === "/api/v1/auth/session"
          ? await Browser.signIn(server, OWN)
          : browser;
      const answer =
        entry.method === "GET"
          ? await actor.get(path)
          : await actor.change(entry.method, path, body);
      const code = codeOf(answer);
      if (entry.scope === "person") {
        expect([key, answer.status, code]).toEqual([key, 403, "ERR_NOT_FOR_PROJECT"]);
        refused.push(key);
        continue;
      }
      // Nothing of another project, whatever the row answers, and a row of the projects changes nothing of it.
      expect([key, answer.text.includes(elsewhere), answer.text.includes(RUN)]).toEqual([
        ...[key, false, false],
      ]);
      // What is there and belongs to somebody else looks the same as what is not there.
      if (/\/(?:runs|sessions)\/:id|:traceId/.test(entry.path) && entry.method === "GET")
        expect([key, answer.status, code]).toEqual(
          entry.missing === null ? [key, 404, "ERR_NOT_FOUND"] : [key, 501, code],
        );
      expect([key, answer.status < 500 || answer.status === 501]).toEqual([key, true]);
      expect([key, code === "ERR_NOT_FOR_PROJECT"]).toEqual([key, false]);
      if (entry.scope === "project" && entry.method !== "GET")
        expect([key, answer.status >= 400]).toEqual([key, true]);
      scoped.push(key);
    }
    expect(refused.length).toBeGreaterThan(40);
    expect(scoped.length).toBeGreaterThan(10);
    // The run of the other project's server: the limited session may not begin one in a project it does not own.
    const begun = await browser.change("POST", "/api/v1/runs", {
      command_id: "scope-run-2",
      goal: "probe",
      mode: "ask",
    });
    expect([begun.status, codeOf(begun)]).toEqual([404, "ERR_NOT_FOUND"]);
  });
});
