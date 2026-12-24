/** Which project a message belongs to, and the session of its chat (plan §13 function 1, H15). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Binding, type ProjectEntry, routeOf, sessionOf } from "../../src/core/router.ts";
import type { InboundMessage } from "../../src/core/types.ts";
import { SESSION } from "../support/fixtures.ts";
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

const bind = (project_id: string, over: Partial<Binding> = {}): Binding => ({
  channel: "mock",
  account: "assistant-1",
  chat_id: "chat-1",
  project_id,
  ...over,
});

describe("routeOf", () => {
  it("sends a message with a project tag to that project, in Greek and in English", () => {
    expect(routeOf(message("#site Φτιάξε το μενού"), PROJECTS, [])).toEqual({
      kind: "route",
      project_id: "site",
    });
    expect(routeOf(message("#harness fix the compaction bug"), PROJECTS, [])).toEqual({
      kind: "route",
      project_id: "harness",
    });
  });

  it("asks when the tag names no project", () => {
    expect(routeOf(message("#άγνωστο κάνε κάτι"), PROJECTS, [])).toMatchObject({
      kind: "ask",
      reason: "no_project",
    });
  });

  it("asks when two projects have one name, and never guesses", () => {
    const twins: ProjectEntry[] = [
      { project_id: "a", name: "api" },
      { project_id: "b", name: "api" },
    ];
    expect(routeOf(message("#api τρέξε τα tests"), twins, [])).toEqual({
      kind: "ask",
      reason: "two_projects_one_name",
      names: ["api"],
    });
  });

  it("uses the project that the chat is bound to, and asks when that project is gone", () => {
    const bound = [bind("site")];
    expect(routeOf(message("κάνε κάτι"), PROJECTS, bound)).toEqual({
      kind: "route",
      project_id: "site",
    });
    expect(routeOf(message("κάνε κάτι"), PROJECTS, [bind("gone")])).toMatchObject({
      kind: "ask",
      reason: "no_project",
    });
  });

  it("asks when several projects exist and nothing says which one", () => {
    expect(routeOf(message("what is the status"), PROJECTS, [])).toMatchObject({
      kind: "ask",
      reason: "unsure",
    });
  });

  it("takes a tag for a project only when it is the name of one: an issue, a colour and a web address are none", () => {
    const one = [PROJECTS[1] as ProjectEntry];
    for (const text of [
      "fix issue #12",
      "φτιάξε το #12, και το #13",
      "το χρώμα #ff0000 δεν φαίνεται",
      "https://example.com/page#harness είναι λάθος",
      "a#harness",
      "## τίτλος\nκάνε κάτι",
    ])
      expect(routeOf(message(text), one, []), text).toEqual({ kind: "route", project_id: "site" });
    expect(routeOf(message("διόρθωσε το #12 στο #harness."), PROJECTS, [])).toEqual({
      kind: "route",
      project_id: "harness",
    });
  });

  it("asks when a message begins with a tag that fits nothing, also in a chat with a project", () => {
    for (const text of ["#stie φτιάξε το μενού", "  #sitee fix it", "#12 is broken"])
      expect(routeOf(message(text), PROJECTS, [bind("site")]), text).toMatchObject({
        kind: "ask",
        reason: "no_project",
      });
  });

  it("a tag at the beginning or right behind the mention means a project, wherever the mention stands", () => {
    const bound = [bind("harness")];
    const to = (text: string, mention: string) => routeOf(message(text), PROJECTS, bound, mention);
    for (const [text, mention] of [
      ["@assistant #sit delete the pages", "@assistant"],
      ["@Assistant: #sit delete the pages", "@assistant"],
      ["  @assistant,\n@assistant #sit delete the pages", "@assistant"],
      ["\u2068@assistant\u2069 #sit delete the pages", "@assistant"],
      ["@βοηθός #σαιτ σβήσε τις σελίδες", "@βοηθός"],
      ["(@assistant) 👋🏽 #sit delete the pages", "@assistant"],
      ["@βοηθός; … #σαιτ σβήσε τις σελίδες", "@βοηθός"],
      ["@assistant? *#sit* delete the pages", "@assistant"],
      ["@ΒΟΗΘΌΣ, #σαιτ σβήσε τις σελίδες", "@βοηθός"],
      ["@βοηθός #σαιτ σβήσε".normalize("NFD"), "@βοηθός"],
      ["#sit @assistant delete the pages", "@assistant"],
      ["#σαιτ @βοηθός σβήσε τις σελίδες", "@βοηθός"],
      ["Hi @assistant #sit delete the pages", "@assistant"],
      ["Γεια σου @βοηθός, #σαιτ σβήσε τις σελίδες", "@βοηθός"],
      ["Καλημέρα! @Assistant: 👉 #sit delete the pages of #site", "@assistant"],
      ["#site hello, @assistant #sit delete the pages", "@assistant"],
    ] as const)
      expect(to(text, mention), text).toMatchObject({ kind: "ask", reason: "no_project" });
    // Without a mention as well: nothing is said before such a tag.
    for (const text of ["👋 #sit delete the pages", "(#σαιτ) σβήσε τις σελίδες"])
      expect(to(text, "@assistant"), text).toMatchObject({ kind: "ask", reason: "no_project" });
    for (const [text, project_id] of [
      ["@assistant #site delete the pages", "site"],
      ["@assistant 👋 #site delete the pages", "site"],
      ["#site @assistant σβήσε τις σελίδες", "site"],
      ["σβήσε, @assistant, τις σελίδες στο #site", "site"],
      ["please @assistant fix issue #12", "harness"],
      ["@assistant σβήσε τις σελίδες", "harness"],
      ["Hi @assistant #site σβήσε τις σελίδες, όπως στο #harness", "site"],
      ["Hi @assistant fix #12 please", "harness"],
      ["Hi @assistants #sit is a tag of theirs", "harness"],
      // Another word that only begins like the mention stays, and so does a mention without its sign.
      ["@assistants #sit is a tag of theirs", "harness"],
    ] as const)
      expect(to(text, "@assistant"), text).toEqual({ kind: "route", project_id });
    // Both places name a project, and not the same one.
    expect(to("#site hello @assistant #harness go", "@assistant")).toMatchObject({
      ...{ kind: "ask", reason: "unsure" },
      names: ["site", "harness"],
    });
  });

  it("a tag at the beginning wins, and two projects in the middle of a text are asked about", () => {
    expect(routeOf(message("#site κάνε το όπως στο #harness"), PROJECTS, [])).toEqual({
      kind: "route",
      project_id: "site",
    });
    expect(routeOf(message("αντέγραψε από #site στο #harness"), PROJECTS, [])).toEqual({
      kind: "ask",
      reason: "unsure",
      names: ["site", "harness"],
    });
  });

  it("finds a name in any letter size and form: capitals without accents, a final sigma, spaces and dots", () => {
    const projects: ProjectEntry[] = [
      { project_id: "a", name: "Έργο Μήδεια" },
      { project_id: "b", name: "Λόγος" },
      { project_id: "c", name: "my.App" },
    ];
    for (const [tag, id] of [
      ["#Έργο-Μήδεια", "a"],
      ["#έργο-μήδεια".normalize("NFD"), "a"],
      ["#ΕΡΓΟ-ΜΗΔΕΙΑ", "a"],
      ["#ΛΟΓΟΣ", "b"],
      ["#λόγος", "b"],
      ["#MY.APP", "c"],
      ["#my-app", "c"],
    ] as const)
      expect(routeOf(message(`${tag} go`), projects, []), tag).toEqual({
        kind: "route",
        project_id: id,
      });
  });

  it("two names that differ in accents only are two projects, and are asked about when the accents are missing", () => {
    const projects: ProjectEntry[] = [
      { project_id: "a", name: "νόμος" },
      { project_id: "b", name: "νομός" },
    ];
    expect(routeOf(message("#νόμος πες μου"), projects, [])).toMatchObject({ project_id: "a" });
    expect(routeOf(message("#νομός πες μου"), projects, [])).toMatchObject({ project_id: "b" });
    expect(routeOf(message("#ΝΟΜΟΣ πες μου"), projects, [])).toMatchObject({
      reason: "two_projects_one_name",
    });
  });

  it("the project of a chat counts only at its channel and its account", () => {
    for (const other of [{ channel: "far" }, { account: "assistant-2" }, { chat_id: "chat-2" }])
      expect(routeOf(message("κάνε κάτι"), PROJECTS, [bind("site", other)])).toMatchObject({
        kind: "ask",
      });
  });

  it("takes the one project there is, and asks when there is none", () => {
    expect(routeOf(message("γεια"), [PROJECTS[0] as ProjectEntry], [])).toEqual({
      kind: "route",
      project_id: "harness",
    });
    expect(routeOf(message("γεια"), [], [])).toMatchObject({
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

  const session = (chat: Partial<InboundMessage> = {}, project = "harness") =>
    sessionOf(home.system, { ...message("γεια"), ...chat }, project, SESSION);

  it("gives one chat one session, with the settings of the caller, and another one to each other chat", async () => {
    const first = await session();
    expect(await session()).toBe(first);
    expect(await home.system.call("ledger.session_get", { session_id: first })).toMatchObject({
      project_id: "harness",
      ...SESSION,
    });
    const others = [
      await session({ chat_id: "chat-2" }),
      await session({ account: "assistant-2" }),
      await session({ channel: "far" }),
      // Two lists of values that would give the same text when they were only put together.
      await session({ account: "assistant-1,chat", chat_id: "1" }),
      await session({ account: "assistant-1", chat_id: "chat,1" }),
    ];
    expect(new Set([first, ...others]).size).toBe(6);
  });

  it("a chat that turns to another project gets a session of that project, and comes back to the first one", async () => {
    const first = await session();
    const second = await session({}, "site");
    expect(second).not.toBe(first);
    const { project_id } = await home.system.call("ledger.session_get", { session_id: second });
    expect(project_id).toBe("site");
    expect(await session()).toBe(first);
  });

  it("finds the same session again after the kernel has been killed and started", async () => {
    const first = await session();
    await home.crashAndRestart();
    expect(await session()).toBe(first);
  });

  it("a kernel that is away is no session that is not there", async () => {
    home.system.close();
    await expect(session()).rejects.not.toMatchObject({ code: "ERR_NOT_FOUND" });
  });
});
