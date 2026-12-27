/**
 * A plugin that a person puts away, brings back, turns off and turns on again (plan §10.7; M7.4 R11 and R28, M5.4 R7): on the page and in
 * the terminal it ends in the same state, and the 30 days of one that came back begin anew. The kernel, its store, the engine and the `web`
 * command are the real ones.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pluginWords } from "../../src/plugins/words.ts";
import { Changes, NIGHT, RULE, ruleOf, SETTING, settingOf } from "../support/changes.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

const DAY = 24 * 60 * 60 * 1_000;
let shop: Workshop;
let changes: Changes;
let page: Awaited<ReturnType<typeof startPage>>;
let ask: Awaited<ReturnType<typeof signedIn>>;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  await changes.taught("lesson-rule", RULE, ruleOf("Κράτα το μήνυμα μικρό"));
  await changes.tried("cand-room", SETTING, settingOf(0.7, 0));
  page = await startPage(shop);
  ask = await signedIn(page);
}, 120_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
});

let count = 0;
const wish = () => `organ-move-${String(++count).padStart(5, "0")}`;
type Act = "archive" | "restore" | "disable" | "enable";
async function onPage(act: Act, id = SETTING, command_id = wish(), query = "") {
  const said = await ask(`/api/v1/organs/${id}/${act}${query}`, {
    method: "POST",
    body: { command_id },
  });
  const json = (await said.json()) as {
    data?: Record<string, unknown>;
    error?: { code: string; message: string };
  };
  return {
    status: said.status,
    data: json.data,
    code: json.error?.code,
    says: json.error?.message,
  };
}
async function inTerminal(act: Act) {
  const words = {
    archive: ["plugins", "archive", SETTING, "--yes"],
    restore: ["plugins", "restore", SETTING],
    disable: ["plugin", "off", SETTING],
    enable: ["plugin", "on", SETTING],
  };
  const done = await shop.cli(words[act]);
  expect(done.exit, done.err).toBe(0);
}

/** What the kernel has written down about the plugin. */
const kept = async () => {
  const { items } = await shop.at.system.call("ledger.organ_accounts", { limit: 200 });
  const found = items.find(({ organ_id }) => organ_id === SETTING);
  if (found === undefined) throw new Error("the plugin has no account");
  return found;
};
/** What the engine makes of it, as the terminal shows it. */
const shown = async () => {
  const said = (await shop.cli(["plugins", "--json"])).json() as {
    accounts: { organ_id: string; state: string; state_since_utc: string; reason: string }[];
  };
  return said.accounts.find(({ organ_id }) => organ_id === SETTING);
};
/** The day on which it came back, as the page is told it. */
const cameBack = async () => {
  const said = (await (await ask("/api/v1/organs")).json()) as {
    data: { plugins: { organs: { organ_id: string; came_back_utc?: string }[] } };
  };
  const found = said.data.plugins.organs.find(({ organ_id }) => organ_id === SETTING);
  if (found === undefined) throw new Error("the page does not know the plugin");
  return found.came_back_utc;
};
/** The plugin has been in use for forty days, so it is not new any more. */
async function isOld() {
  const state_since_utc = await isSince("active", 40);
  expect(await shown()).toMatchObject({ state: "active", state_since_utc });
  expect((await shown())?.reason).not.toBe("new");
}
/** The engine writes down that the plugin is in this state since so many days. */
async function isSince(state: "active" | "stale", days: number): Promise<string> {
  const { pinned: _, ...account } = {
    ...{ organ_id: SETTING, organ_kind: "memory_context", provenance: "harness", state },
    ...{ invocations_30d: 0, errors_30d: 0, avg_prompt_tokens: 0, avg_wall_ms: 0 },
    ...{ last_used_utc: null, installed_sha256: await changes.live(SETTING), pinned: false },
  } as Awaited<ReturnType<typeof kept>>;
  const state_since_utc = new Date(Date.now() - days * DAY).toISOString();
  await shop.at.system.call("ledger.record_organ", { ...account, state_since_utc });
  return state_since_utc;
}

describe("while a run may be working with it", () => {
  // The other tests need it to be over, however this one ends.
  afterAll(() => shop.at.owner.call("run.cancel", { run_id: NIGHT, reason: "user_cancelled" }));

  it("it stays, and the page says so with the words of the terminal", async () => {
    // The run of the calendar has not begun yet, so nobody knows what it works with.
    for (const language of ["en", "el"] as const) {
      const refused = await onPage("archive", SETTING, wish(), `?language=${language}`);
      expect(refused).toMatchObject({ status: 409, code: "ERR_IN_USE" });
      expect(refused.says).toBe(pluginWords(language).refused.ERR_IN_USE?.(SETTING));
    }
    expect(await changes.live(SETTING)).not.toBeNull();
  });
});

describe.each([
  ["on the page", async (act: Act) => expect((await onPage(act)).status).toBe(200)],
  ["in the terminal", inTerminal],
] as const)("%s", (_, move) => {
  it.each([
    ["put away and brought back", "archive", "restore", "archived"],
    ["turned off and on again", "disable", "enable", null],
  ] as const)("a plugin that is %s has its 30 days anew", async (_, away, back, stateAway) => {
    await isOld();
    const before = Date.now();
    await move(away);
    expect(await changes.live(SETTING)).toBeNull();
    // Turning off is the kernel's act alone, and the next review of the engine writes it down.
    if (stateAway !== null) {
      const account = await kept();
      expect(account.state).toBe(stateAway);
      expect(Date.parse(account.state_since_utc)).toBeGreaterThanOrEqual(before);
      expect(await shown()).toMatchObject({
        state: stateAway,
        state_since_utc: account.state_since_utc,
      });
    }

    // What is away has not come back.
    if (stateAway !== null) expect(await cameBack()).toBeUndefined();

    const between = Date.now();
    await move(back);
    expect(await changes.live(SETTING)).not.toBeNull();
    const account = await kept();
    expect(account.state).toBe("active");
    expect(Date.parse(account.state_since_utc)).toBeGreaterThanOrEqual(between);
    expect(await shown()).toMatchObject({
      ...{ state: "active", state_since_utc: account.state_since_utc, reason: "new" },
    });
    expect(await cameBack()).toBe(account.state_since_utc);
  });
});

describe("the page", () => {
  it("does one thing for one command, also when it comes twice at once", async () => {
    const command_id = wish();
    const [one, other] = await Promise.all([
      onPage("archive", SETTING, command_id),
      onPage("archive", SETTING, command_id),
    ]);
    expect(one).toMatchObject({
      status: 200,
      data: { organ_id: SETTING, before: "active", after: "archived" },
    });
    expect(other).toEqual(one);
    expect(await onPage("archive", SETTING, command_id)).toEqual(one);
    // Another wish finds it in the archive already, and the same number for something else is refused.
    const again = await onPage("archive");
    expect(again).toMatchObject({ status: 409, code: "ERR_ARCHIVED" });
    expect(again.says).toBe(pluginWords("en").refused.ERR_ARCHIVED?.(SETTING));
    expect((await onPage("restore", SETTING, command_id)).code).toBe("ERR_COMMAND_CONFLICT");
    // It was put away and not turned off, so turning it on is not the way back.
    expect(await onPage("enable")).toMatchObject({ status: 409, code: "ERR_INVALID_TRANSITION" });
    expect(await changes.live(SETTING)).toBeNull();
    expect((await onPage("restore")).data).toEqual({
      ...{ organ_id: SETTING, before: "archived", after: "active" },
    });
    expect(await onPage("restore")).toMatchObject({ status: 409, code: "ERR_INVALID_TRANSITION" });
  });

  it("does not put away what the owner has pinned, or what is no plugin", async () => {
    await shop.at.owner.call("ledger.pin_organ", { organ_id: SETTING, pinned: true });
    const pinned = await onPage("archive");
    expect(pinned).toMatchObject({ status: 409, code: "ERR_PINNED" });
    expect(pinned.says).toBe(pluginWords("en").refused.ERR_PINNED?.(SETTING));
    await shop.at.owner.call("ledger.pin_organ", { organ_id: SETTING, pinned: false });
    expect(await onPage("archive", RULE)).toMatchObject({ status: 409, code: "ERR_NO_PLUGIN" });
    expect(await onPage("archive", "nobody")).toMatchObject({ status: 404, code: "ERR_NOT_FOUND" });
    expect(await changes.live(SETTING)).not.toBeNull();
    expect(await changes.live(RULE)).not.toBeNull();
  });

  it("turns learned lines on again, which have no account of a plugin", async () => {
    expect((await onPage("disable", RULE)).status).toBe(200);
    expect(await changes.live(RULE)).toBeNull();
    expect(await onPage("enable", RULE)).toMatchObject({
      ...{ status: 200, data: { artifact_id: RULE, restored: true } },
    });
    expect(await changes.live(RULE)).not.toBeNull();
  });

  it("moves nothing for somebody who has not signed in", async () => {
    for (const act of ["archive", "restore", "enable"]) {
      const said = await fetch(`${page.origin}/api/v1/organs/${SETTING}/${act}`, {
        method: "POST",
        headers: { origin: page.origin, "content-type": "application/json" },
        body: JSON.stringify({ command_id: wish() }),
      });
      expect(said.status).toBe(401);
    }
    expect(await changes.live(SETTING)).not.toBeNull();
  });
});

it("a plugin that nobody used for a while was never away, so no day of a return is told", async () => {
  await isSince("stale", 10);
  await isSince("active", 1);
  expect(await kept()).toMatchObject({ state: "active", state_before: "stale" });
  expect(await cameBack()).toBeUndefined();
});
