/**
 * A yes to all commands like the one of a question, at the server of the page (plan §6.2). Only the person at this computer gives it, for exactly the
 * rule that they have read, and to a question that still stands as they saw it. The run, its worker and the kernel are the real ones.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AlwaysRule, OpenApprovals, RunView, SitePermissions } from "@harness/bff/wire";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { Phone, typeWords } from "../../../bff/test/support/home.ts";
import { codeOf, dataOf } from "../../../bff/test/support/web.ts";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { type PageInside, pageInside } from "../support/page-inside.ts";
import { bash, Workshop } from "../support/workshop.ts";

const DONE = says(text("Έτοιμο."));
let shop: Workshop;
let page: PageInside;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([DONE]);
  writeFileSync(shop.inProject("Makefile"), "docs:\n\t@echo docs >> ran.txt\n");
  page = await pageInside(shop);
}, 120_000);
afterAll(async () => {
  await page.close();
  await shop.close();
});
const rules = () => join(shop.at.home, "config", "rules.toml");
beforeEach(() => rmSync(rules(), { force: true }));

/** A run in the background that has asked about this command, and what the page knows of the question. */
async function asked(shell: string, mode = "accept-edits") {
  await shop.modelSays([bash(shell), DONE]);
  const words = ["--mode", mode, "--check", "true", "--wait-minutes", "5"];
  const begun = await shop.cli(["run", "--detach", "--json", ...words, "Χτίσε"]);
  const { run_id } = begun.json() as { run_id: string };
  await shop.questionCode();
  const { approvals } = await page.owner.read<RunView>(`/runs/${run_id}`);
  const [question] = approvals.questions;
  if (question === undefined) throw new Error("the page knows of no question");
  const seen = () => ({
    command_id: randomUUID(),
    expected_revision: question.decision_revision,
    payload_sha256: question.payload_sha256,
  });
  const at = `/approvals/${question.approval_id}`;
  const ends = async () => {
    for (;;) {
      const run = await shop.at.system.call("run.get", { run_id });
      if (run.receipt !== undefined) return run.state;
      await new Promise((done) => setTimeout(done, 100));
    }
  };
  const denies = async () => {
    expect(codeOf(await page.owner.post(`${at}/deny`, seen()))).toBe("ok");
    await ends();
  };
  return { always: approvals.always[question.approval_id], at, seen, ends, denies };
}

it("is for exactly the rule that was read, and the run goes on after it", async () => {
  const { always, at, seen, ends } = await asked("make docs");
  expect(always).toBe('"make docs"');
  const rule = await page.owner.read<AlwaysRule>(`${at}/always`);
  expect(rule.rows.el.map(([, said]) => said).join("\n")).toContain('prefix = ["make", "docs"]');
  expect(rule.title.en).not.toBe(rule.title.el);
  // Reading it has written nothing.
  expect(existsSync(rules())).toBe(false);
  // Another rule than the one that was shown, and a question that is another one now.
  const other = await page.owner.post(`${at}/always`, { ...seen(), rule_sha256: "0".repeat(64) });
  expect([other.status, codeOf(other)]).toEqual([409, "ERR_STALE_BASE"]);
  const body = { ...seen(), rule_sha256: rule.sha256 };
  const stale = await page.owner.post(`${at}/always`, { ...body, payload_sha256: "0".repeat(64) });
  expect([stale.status, codeOf(stale)]).toEqual([409, "ERR_STALE_BASE"]);
  expect(existsSync(rules())).toBe(false);
  expect((await page.owner.read<OpenApprovals>("/approvals")).questions).toHaveLength(1);

  expect(codeOf(await page.owner.post(`${at}/always`, body))).toBe("ok");
  expect(await ends()).toBe("succeeded");
  expect(readFileSync(shop.inProject("ran.txt"), "utf8")).toBe("docs\n");
  const { rules: kept } = await page.owner.read<SitePermissions>("/permissions");
  expect(kept).toMatchObject([
    {
      id: "always-make-docs",
      decision: "allow",
      is_always: true,
      said_on: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    },
  ]);
});

it("is not there for what no line could say, and not in the mode ask", async () => {
  const wide = await asked("make docs && make other");
  expect(wide.always).toBeUndefined();
  const none = await page.owner.get(`${wide.at}/always`);
  expect([none.status, codeOf(none)]).toEqual([409, "ERR_DENIED"]);
  const forced = await page.owner.post(`${wide.at}/always`, {
    ...wide.seen(),
    rule_sha256: "0".repeat(64),
  });
  expect(forced.status).toBe(409);
  await wide.denies();
  const asks = await asked("make docs", "ask");
  expect(asks.always).toBeUndefined();
  expect((await page.owner.get(`${asks.at}/always`)).status).toBe(409);
  await asks.denies();
  expect(existsSync(rules())).toBe(false);
});

it("a phone never comes to it, also one that answers for the owner", async () => {
  const { at, seen, denies } = await asked("make docs");
  const { words } = dataOf<{ words: string }>(
    await page.owner.post("/devices/pair", { acts_for_owner: true }),
  );
  const paired = await typeWords(page.server, page.certificate, words, "phone");
  const phone = new Phone(page.server, page.certificate, paired);
  const { sha256 } = await page.owner.read<AlwaysRule>(`${at}/always`);
  // For a phone there is no such address.
  for (const [method, path, body] of [
    ["GET", `${at}/always`, undefined],
    ["POST", `${at}/always`, { ...seen(), rule_sha256: sha256 }],
    ["GET", "/permissions", undefined],
  ] as const) {
    const answer = await phone.ask(method, path, body);
    expect([path, answer.status]).toEqual([path, 404]);
  }
  expect(existsSync(rules())).toBe(false);
  await denies();
});
