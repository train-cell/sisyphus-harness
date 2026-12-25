/**
 * A session for some projects (`web --project`) sees and changes only what its projects own. Each row of the table says whom it is for
 * (its scope): a "person" row is refused to such a session in the router; a "project" row answers nothing of a project that is not its
 * own; an "open" row needs no project. The walk is over every row of the table, against a real kernel with a session of another
 * project, so a new row without a scope does not load at all.
 */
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

/** The path with each parameter filled: the session of the other project for a session, and a name that is nobody's otherwise. */
function concrete(entry: Entry, elsewhere: string): string {
  return entry.path
    .replace("/api/v1", "")
    .replace(":id", entry.path.includes("/sessions/:id") ? elsewhere : "none-id-1")
    .replace(":turn", "0")
    .replace(":sha256", "0".repeat(64))
    .replace(":artifactId", "artifact-none-1")
    .replace(":traceId", "trace-none-1")
    .replace(":name", "name-none-1")
    .replace(/:\w+/g, "none-id-1");
}

describe("a session for some projects", () => {
  it("is refused every row of the whole person, and sees and changes nothing of another project in the rows of the projects", async () => {
    const { session_id: elsewhere } = await lab.at.system.call("ledger.session_create", {
      surface: "studio",
      mode: "ask",
      model_profile: "replay",
      project_id: PROJECT,
    });
    const server = await lab.serve({
      ports: { ...lab.ports, project: { id: PROJECT, name: PROJECT, branch: async () => "main" } },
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
      expect([key, answer.text.includes(elsewhere)]).toEqual([key, false]);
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
