/**
 * What a person has set up on this computer, through the page (plan Appendix C): the real `web` command beside the real kernel, and the
 * same things asked of the commands in the terminal. Nothing is replaced but the model, which is played from a cassette.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { SessionMessages } from "@harness/runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { Changes, MODEL, SETTING, settingOf } from "../support/changes.ts";
import { measured } from "../support/profile.ts";
import { type Told, unsaidIn } from "../support/told.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { bash, Workshop } from "../support/workshop.ts";

const ROOT = resolve(import.meta.dirname, "../../../..");
let shop: Workshop;
let ask: Awaited<ReturnType<typeof signedIn>>;
let commands = 0;
const command_id = () => `cmd-setup-${++commands}`;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  await shop.scene([says(text("Έτοιμο."))]);
  ask = await signedIn(await startPage(shop));
}, 120_000);

afterAll(async () => {
  await stopPages();
  await shop.close();
});

interface Said<T> {
  readonly status: number;
  readonly data: T;
  readonly error?: { readonly code: string; readonly message: string };
  readonly raw: string;
}

async function said<T = Record<string, unknown>>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<Said<T>> {
  const response = await ask(`/api/v1${path}`, init);
  const raw = await response.text();
  return { status: response.status, raw, ...(JSON.parse(raw) as Omit<Said<T>, "status" | "raw">) };
}
const change = <T = Record<string, unknown>>(method: string, path: string, body: object = {}) =>
  said<T>(path, { method, body: { command_id: command_id(), ...body } });
const printed = async (...words: string[]) =>
  JSON.parse((await shop.cli([...words, "--json"])).out) as Record<string, unknown>;

describe("the doctor", () => {
  it("finds what the command finds, and names no key", async () => {
    const page = await said<{ is_ready: boolean; checks: { id: string; state: string }[] }>(
      "/doctor",
    );
    expect(page.status).toBe(200);
    const inTerminal = (await printed("doctor")) as unknown as typeof page.data;
    const seen = ({ checks }: typeof page.data) => checks.map(({ id, state }) => [id, state]);
    expect(seen(page.data)).toEqual(seen(inTerminal));
    expect(page.data.is_ready).toBe(inTerminal.is_ready);
    expect(page.data.checks.map(({ id }) => id)).toContain("kernel");
  }, 120_000);

  it("tells the page what each sentence is about, as the sentence says it, and a report in the terminal has none of it", async () => {
    const { data } = await said<{ checks: Told[] }>("/doctor");
    const about = data.checks.filter(({ values }) => values !== undefined);
    expect(about.map(({ id }) => id)).toEqual(
      expect.arrayContaining(["node", "kernel", "home", "space", "measured", "models"]),
    );
    expect(about.flatMap(unsaidIn)).toEqual([]);
    const home = data.checks.find(({ id }) => id === "home");
    expect(home?.values).toEqual({ place: shop.at.home });
    // What a program reads is pasted into reports, and the values name the things of the person.
    const inTerminal = (await printed("doctor")) as unknown as { checks: Told[] };
    expect(inTerminal.checks.filter((check) => "values" in check)).toEqual([]);
  }, 120_000);
});

describe("the skills", () => {
  type Listed = { skills: { skill: string; is_pinned: boolean }[]; away: string[] };
  const list = async () => (await said<Listed>("/skills")).data;
  const listed = async () => (await list()).skills.map(({ skill }) => skill);

  it("are pinned, put away and brought back by a person, and a pinned one stays", async () => {
    const [skill = ""] = await listed();
    expect(skill).toMatch(/^skill\./);
    const at = `/skills/${skill}`;
    expect(await change("POST", `${at}/pin`)).toMatchObject({
      status: 200,
      data: { organ_id: skill, pinned: true },
    });
    const pinned = (await list()).skills.filter(({ is_pinned }) => is_pinned);
    expect(pinned.map((one) => one.skill)).toEqual([skill]);
    const kept = await change("POST", `${at}/archive`);
    expect(kept).toMatchObject({ status: 409, error: { code: "ERR_SKILL_PINNED" } });
    expect(await listed()).toContain(skill);

    expect((await change("POST", `${at}/unpin`)).data).toMatchObject({ pinned: false });
    const body = { command_id: command_id() };
    const away = await said(`${at}/archive`, { method: "POST", body });
    expect(away.data).toMatchObject({ organ_id: skill, state: "archived" });
    expect(await listed()).not.toContain(skill);
    expect((await list()).away).toEqual([skill]);
    // The same request again is the same command, and the kernel has the skill as one that was put away.
    expect(await said(`${at}/archive`, { method: "POST", body })).toEqual(away);
    const accounts = await shop.at.system.call("ledger.organ_accounts", {});
    const own = accounts.items.find(({ organ_id }) => organ_id === skill);
    expect(own).toMatchObject({ state: "archived", pinned: false });

    expect((await change("POST", `${at}/restore`)).data).toMatchObject({ state: "active" });
    expect(await listed()).toContain(skill);
    const again = await change("POST", `${at}/restore`);
    expect(again).toMatchObject({ status: 409, error: { code: "ERR_INVALID_TRANSITION" } });
  }, 120_000);

  it("say how often tasks got each one and when the last time was, as the terminal does, and that nobody counts while nobody does", async () => {
    interface Used {
      readonly counts_use: boolean;
      readonly skills: readonly {
        readonly skill: string;
        readonly uses: number | null;
        readonly last_used_utc: string | null;
      }[];
    }
    const seen = async (from: Used) => ({
      counts_use: from.counts_use,
      skills: Object.fromEntries(
        from.skills
          .filter(({ skill }) => skill.startsWith("skill."))
          .map(({ skill, uses, last_used_utc }) => [skill, [uses, last_used_utc]]),
      ),
    });
    const both = async () => [
      await seen((await said<Used>("/skills")).data),
      await seen((await printed("skills")) as unknown as Used),
    ];
    const [before, inTerminal] = await both();
    expect(before).toEqual(inTerminal);
    expect(before?.counts_use).toBe(false);
    expect(before?.skills["skill.fix-failing-test"]).toEqual([null, null]);

    for (const flag of ["evolve.observe", "skills.fitting"])
      expect((await shop.cli(["flags", "set", flag, "on"])).exit).toBe(0);
    // Its words fit the skill `fix-failing-test`, so the skill goes along.
    expect((await shop.cli(["run", "Ένα τεστ αποτυγχάνει, φτιάξε το"])).exit).toBeLessThan(2);
    execFileSync(
      join(ROOT, ".venv/bin/python"),
      ["-m", "harness_evolve", "observe", "--app-home", shop.at.home],
      { cwd: ROOT },
    );
    const [after, thenInTerminal] = await both();
    expect(after).toEqual(thenInTerminal);
    expect(after?.counts_use).toBe(true);
    expect(after?.skills["skill.fix-failing-test"]).toEqual([1, expect.stringMatching(/^20\d\d-/)]);
    expect(after?.skills["skill.commit-message"]).toEqual([0, null]);
  }, 120_000);

  it("a name that is none is refused before anybody is asked, and one that nobody knows is not there", async () => {
    expect(await change("POST", "/skills/..%2Fx/pin")).toMatchObject({ status: 400 });
    expect(await change("POST", "/skills/skill.νέο/archive")).toMatchObject({ status: 400 });
    const unknown = await change("POST", "/skills/skill.nobody/archive");
    expect(unknown).toMatchObject({ status: 404, error: { code: "ERR_NOT_FOUND" } });
  }, 120_000);
});

describe("the senders of webhooks", () => {
  it("get a secret that is shown once, and the command in the terminal sees the same sender", async () => {
    const body = { command_id: command_id(), name: "forge", event: "push" };
    const made = await said<{ value: string; path: string }>("/webhooks", { method: "POST", body });
    expect(made).toMatchObject({ status: 201, data: { path: "/hooks/forge" } });
    expect(made.data.value).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    // A request that the browser sends again makes no second secret.
    expect(await said("/webhooks", { method: "POST", body })).toEqual(made);

    const listed = await said("/webhooks");
    const row = { name: "forge", event: "push", secret: "webhook.forge", has_secret: true };
    expect(listed.data).toEqual({ items: [{ ...row, waiting: 0, starts: [] }] });
    expect((await printed("gateway", "hooks")).hooks).toEqual([{ ...row, waiting: 0, starts: [] }]);
    const file = readFileSync(join(shop.at.home, "config/webhooks.json"), "utf8");
    for (const text of [listed.raw, file]) expect(text).not.toContain(made.data.value.slice(6, 30));
  }, 120_000);

  it("a secret that is given is never said again, a wrong one is not repeated, and one that goes is forgotten", async () => {
    const secret = `whsec_${"k".repeat(43)}=`;
    const given = await change("POST", "/webhooks", { name: "shop", event: "paid", secret });
    expect(given).toMatchObject({ status: 201, data: { name: "shop", value: null } });
    expect(given.raw).not.toContain("kkkk");
    const wrong = await change("POST", "/webhooks", {
      ...{ name: "bad", event: "paid" },
      secret: "άλλο-μυστικό-1234",
    });
    expect(wrong).toMatchObject({ status: 400 });
    expect(wrong.raw).not.toContain("1234");
    const name = await change("POST", "/webhooks", { name: "Κακό", event: "paid" });
    expect(name.status).toBe(400);

    const left = await change<{ items: { name: string }[] }>("DELETE", "/webhooks", {
      name: "shop",
    });
    expect(left.data.items.map((one) => one.name)).toEqual(["forge"]);
    const { is_set } = await shop.at.system.call("trust.secret_status", { name: "webhook.shop" });
    expect(is_set).toBe(false);
    expect(await change("DELETE", "/webhooks", { name: "shop" })).toMatchObject({ status: 404 });
  }, 120_000);
});

describe("the servers of MCP tools", () => {
  type Listed = {
    servers: { name: string; from: string; is_hidden: boolean; variables: string[] }[];
  };
  const file = () => join(shop.at.home, "config/mcp.json");

  it("are the ones of the person and of the project, and only the file of the person is written", async () => {
    const project = JSON.stringify({
      mcpServers: { docs: { command: "docs-server" }, own: { command: "of-the-project" } },
    });
    writeFileSync(shop.inProject(".mcp.json"), project);
    mkdirSync(dirname(file()), { recursive: true });
    writeFileSync(file(), JSON.stringify({ note: "μένει", mcpServers: {} }), { mode: 0o600 });
    const settings = { command: "own-server", args: ["--root", "έργα"], env: { MODE: "quiet" } };
    const made = await change<Listed>("POST", "/mcp", { name: "own", settings });
    expect(made.status).toBe(201);
    const { servers } = (await said<Listed>("/mcp")).data;
    expect(servers).toMatchObject([
      { name: "own", from: "own", is_hidden: false, variables: ["MODE"] },
      { name: "docs", from: "project", is_hidden: false },
      { name: "own", from: "project", is_hidden: true },
    ]);
    expect(servers[0]).toMatchObject({ runs: "own-server --root έργα", kind: "stdio" });
    expect(made.raw).not.toContain("quiet");
    expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({
      note: "μένει",
      mcpServers: { own: settings },
    });

    const taken = await change("POST", "/mcp", { name: "own", settings: { command: "other" } });
    expect(taken).toMatchObject({ status: 409, error: { code: "ERR_EXISTS" } });
    const replaced = { name: "own", settings: { command: "other" }, replaces: true };
    expect((await change("POST", "/mcp", replaced)).status).toBe(201);
    expect((await change<Listed>("DELETE", "/mcp", { name: "own" })).data.servers).toMatchObject([
      { name: "docs" },
      { name: "own", from: "project", is_hidden: false },
    ]);
    expect(await change("DELETE", "/mcp", { name: "own" })).toMatchObject({ status: 404 });
    expect(readFileSync(shop.inProject(".mcp.json"), "utf8")).toBe(project);
  }, 120_000);

  it("a file that a program cannot write back as it is stays as it is, and the page says why", async () => {
    const before = readFileSync(file(), "utf8");
    const mine = `{\n  // δικό μου\n  "mcpServers": { "eins": { "command": "x" }, },\n}\n`;
    writeFileSync(file(), mine);
    // A run reads it, so the page shows it. To write it would lose the comment.
    expect((await said<Listed>("/mcp")).data.servers).toMatchObject([{ name: "eins" }, {}, {}]);
    for (const refused of [
      await change("POST", "/mcp", { name: "zwei", settings: { command: "y" } }),
      await change("DELETE", "/mcp", { name: "eins" }),
    ]) {
      expect(refused).toMatchObject({ status: 409, error: { code: "ERR_MCP_FILE" } });
      expect(refused.error?.message).toContain("config/mcp.json");
      expect(refused.error?.message).toContain("comment");
    }
    expect(readFileSync(file(), "utf8")).toBe(mine);

    writeFileSync(file(), before);
    chmodSync(file(), 0o400);
    const locked = await change("POST", "/mcp", { name: "zwei", settings: { command: "y" } });
    expect(locked).toMatchObject({ status: 409, error: { code: "ERR_FILE_UNWRITABLE" } });
    expect(locked.error?.message).toContain("config/mcp.json was not written");
    chmodSync(file(), 0o600);
    // An empty object is a file without servers.
    writeFileSync(file(), "{}\n");
    expect(
      (await change("POST", "/mcp", { name: "zwei", settings: { command: "y" } })).status,
    ).toBe(201);
    writeFileSync(file(), before);
  }, 120_000);

  it("a server with a key in it is refused with the reason, and the key is said nowhere", async () => {
    const before = readFileSync(file(), "utf8");
    const key = `sk-${"a1B2c3D4".repeat(5)}`;
    for (const settings of [
      { command: "x", env: { API_KEY: key } },
      { command: "x", args: ["--token", key] },
      { url: `https://example.com/mcp?token=${key}` },
      { url: "https://example.com/mcp", headers: { Authorization: `Bearer ${key}` } },
      // A variable that nobody here knows, as MCP programs write it.
      { command: "x", args: [`$${"{HOME}"}/x`] },
      {},
    ]) {
      const refused = await change("POST", "/mcp", { name: "keyed", settings });
      expect(refused, JSON.stringify(settings)).toMatchObject({
        status: 400,
        error: { code: "ERR_MCP_SETTINGS" },
      });
      expect(refused.raw).not.toContain(key);
    }
    expect(readFileSync(file(), "utf8")).toBe(before);
    expect(existsSync(join(shop.at.home, "run/servers"))).toBe(false);
  }, 120_000);
});

describe("the policies of the context", () => {
  it("say what was learned for a model, what its profile says and what counts first", async () => {
    type Policies = { order: string[]; default: object; models: { model_id: string }[] };
    const changes = await Changes.in(shop);
    const sha256 = await changes.tried("learned-setting", SETTING, settingOf(0.6, 700));
    await shop.cli(["run", "Πες γεια", "--mode", "plan"]);
    await measured(shop, { compaction_point_ratio: 0.5, procedural_allowance_tokens: 300 });
    const { data } = await said<Policies>("/context-policies");
    expect(data.order).toEqual(["owner", "project", "learned", "stored", "default"]);
    expect(data.default).toEqual({
      trigger_ratio: expect.any(Number),
      procedural_allowance_tokens: expect.any(Number),
    });
    const own = data.models.find(({ model_id }) => model_id === MODEL);
    expect(own).toMatchObject({
      learned: {
        ...{ artifact_id: SETTING, sha256 },
        ...{ trigger_ratio: 0.6, procedural_allowance_tokens: 700 },
      },
      profiles: [{ source: "owner", profile_id: "mine", trigger_ratio: 0.5, status: "unverified" }],
    });
  }, 180_000);
});

describe("words for a run that works", () => {
  it("reach the model after its current call, and nobody is told that a run has read them when none works", async () => {
    const server = await shop.modelSays([bash("sleep 6"), says(text("Σταμάτησα."))]);
    const begun = await change<{ run_id: string; session_id: string }>("POST", "/runs", {
      ...{ goal: "Περίμενε λίγο", mode: "accept_edits" },
    });
    expect(begun.status, begun.raw).toBe(201);
    const { run_id, session_id } = begun.data;
    await expect.poll(() => server.player.requests.length).toBe(1);
    const words = { text: "και μετά σταμάτα", command_id: command_id() };
    const at = `/sessions/${session_id}/steer`;
    const sent = await said(at, { method: "POST", body: words });
    expect(sent).toMatchObject({ status: 200, data: { run_id } });
    expect(await said(at, { method: "POST", body: words })).toEqual(sent);
    await expect
      .poll(async () => (await shop.at.system.call("run.get", { run_id })).state)
      .toBe("succeeded");
    const last = JSON.stringify(server.player.requests.at(-1));
    expect(last.split("και μετά σταμάτα")).toHaveLength(2);

    const late = await change("POST", at, { text: "κι άλλο" });
    expect(late).toMatchObject({ status: 409, error: { code: "ERR_NO_OPEN_RUN" } });
    const nobody = await change("POST", "/sessions/session-nobody/steer", { text: "x" });
    expect(nobody.status).toBe(404);
  }, 180_000);

  it("stay when the run is stopped before it reads them, until the person takes them back", async () => {
    type Unread = { items: { message_id: string; text: string }[] };
    const server = await shop.modelSays([bash("sleep 60"), says(text("Ποτέ."))]);
    const begun = await change<{ run_id: string; session_id: string }>("POST", "/runs", {
      ...{ goal: "Περίμενε πολύ", mode: "accept_edits" },
    });
    const { run_id, session_id } = begun.data;
    await expect.poll(() => server.player.requests.length).toBe(1);
    const words = "άλλαξε και το δεύτερο αρχείο";
    const sent = await change("POST", `/sessions/${session_id}/steer`, { text: words });
    expect(sent.status, sent.raw).toBe(200);
    const at = `/runs/${run_id}/unread`;
    // The run still can read them, so they are nobody else's.
    expect((await said<Unread>(at)).data).toEqual({ items: [], redacted: false });
    const [waits] = await new SessionMessages(shop.at.system, session_id).waiting();
    const early = await change("POST", `${at}/forget`, { message_id: waits?.id });
    expect(early).toMatchObject({ status: 409, error: { code: "ERR_CONFLICT" } });

    const { lease_epoch } = await shop.at.system.call("run.get", { run_id });
    const stopped = await change("POST", `/runs/${run_id}/cancel`, {
      expected_revision: lease_epoch,
    });
    expect(stopped.status, stopped.raw).toBe(200);
    await expect
      .poll(async () => (await shop.at.system.call("run.get", { run_id })).state)
      .toBe("cancelled");
    const left = await said<Unread>(at);
    expect(left.data.items).toEqual([{ message_id: waits?.id, text: words }]);

    // Words of one run are not taken back through another one.
    const other = await change<{ run_id: string }>("POST", "/runs", {
      ...{ goal: "Πες γεια", mode: "plan" },
    });
    const wrong = { message_id: waits?.id };
    await expect
      .poll(async () => {
        const { receipt } = await shop.at.system.call("run.get", { run_id: other.data.run_id });
        return receipt === undefined;
      })
      .toBe(false);
    const elsewhere = await change(`POST`, `/runs/${other.data.run_id}/unread/forget`, wrong);
    expect(elsewhere).toMatchObject({ status: 200, data: { forgotten: false } });

    expect(await change("POST", `${at}/forget`, wrong)).toMatchObject({
      ...{ status: 200, data: { forgotten: true } },
    });
    expect((await said<Unread>(at)).data).toEqual({ items: [], redacted: false });
    expect((await change("POST", `${at}/forget`, wrong)).data).toEqual({ forgotten: false });
    expect(JSON.stringify(server.player.requests)).not.toContain(words);
  }, 180_000);
});
