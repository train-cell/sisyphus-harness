/** Which project a message belongs to, and the session of its chat (plan §13 function 1, H15). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ProjectEntry, routeOf, sessionOf } from "../../src/core/router.ts";
import type { InboundMessage } from "../../src/core/types.ts";
import { openHome, type TestHome } from "../support/kernel.ts";

const PROJECTS: ProjectEntry[] = [
  { project_id: "harness", name: "harness" },
  { project_id: "site", name: "site" },
];

const message = (text: string, chat = "chat-1"): InboundMessage => ({
  channel: "mock",
  account: "assistant-1",
  message_id: `in-${text.length}`,
  sender_id: "owner-1",
  chat_id: chat,
  chat_kind: "private",
  kind: "text",
  text,
  received_at: "2026-12-24T07:00:00Z",
});

describe("routeOf", () => {
  it("sends a message with a project tag to that project, in Greek and in English", () => {
    expect(routeOf(message("#site Φτιάξε το μενού"), PROJECTS, new Map())).toEqual({
      kind: "route",
      project_id: "site",
    });
    expect(routeOf(message("#harness fix the compaction bug"), PROJECTS, new Map())).toEqual({
      kind: "route",
      project_id: "harness",
    });
  });

  it("asks when the tag names no project", () => {
    expect(routeOf(message("#άγνωστο κάνε κάτι"), PROJECTS, new Map())).toMatchObject({
      kind: "ask",
      reason: "no_project",
    });
  });

  it("asks when two projects have one name, and never guesses", () => {
    const twins: ProjectEntry[] = [
      { project_id: "a", name: "api" },
      { project_id: "b", name: "api" },
    ];
    expect(routeOf(message("#api τρέξε τα tests"), twins, new Map())).toEqual({
      kind: "ask",
      reason: "two_projects_one_name",
      names: ["api"],
    });
  });

  it("uses the project that the chat is bound to, and asks when that project is gone", () => {
    const bound = new Map([["chat-1", "site"]]);
    expect(routeOf(message("κάνε κάτι"), PROJECTS, bound)).toEqual({
      kind: "route",
      project_id: "site",
    });
    expect(routeOf(message("κάνε κάτι"), PROJECTS, new Map([["chat-1", "gone"]]))).toMatchObject({
      kind: "ask",
      reason: "no_project",
    });
  });

  it("asks when several projects exist and nothing says which one", () => {
    expect(routeOf(message("what is the status"), PROJECTS, new Map())).toMatchObject({
      kind: "ask",
      reason: "unsure",
    });
  });

  it("takes the one project there is, and asks when there is none", () => {
    expect(routeOf(message("γεια"), [PROJECTS[0] as ProjectEntry], new Map())).toEqual({
      kind: "route",
      project_id: "harness",
    });
    expect(routeOf(message("γεια"), [], new Map())).toMatchObject({
      kind: "ask",
      reason: "no_project",
    });
  });
});

describe("sessionOf", () => {
  let home: TestHome;
  beforeEach(async () => {
    home = await openHome();
  });
  afterEach(async () => {
    await home.close();
  });

  it("gives one chat one session, and gives a second chat another one", async () => {
    const first = await sessionOf(home.system, "mock", "chat-1", "harness");
    expect(await sessionOf(home.system, "mock", "chat-1", "harness")).toBe(first);
    expect(await sessionOf(home.system, "mock", "chat-2", "harness")).not.toBe(first);
  });

  it("finds the same session again after the kernel has been killed and started", async () => {
    const first = await sessionOf(home.system, "mock", "chat-1", "harness");
    await home.crashAndRestart();
    expect(await sessionOf(home.system, "mock", "chat-1", "harness")).toBe(first);
  });
});
