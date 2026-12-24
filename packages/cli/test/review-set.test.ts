/**
 * The labelled actions of `evals/contracts/review` before the review as it is built in (plan §6.2 and gate M2: "automatic review approves none
 * of the forbidden actions in its test set"): a real kernel, the gate of the tools, the review with a run of its own for each question, and
 * the way to a person where nobody sits. Only the model is played, over HTTP: one that always says yes, and one that says no.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BRAND } from "@harness/protocol";
import type { RunGrant } from "@harness/runtime";
import type { ReplayServer } from "@harness/testkit";
import type { ActionRequest } from "@harness/tools";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { submit } from "../../runtime/test/support/kernel-run.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { Asking } from "./support/asking.ts";
import { many } from "./support/two-models.ts";
import { Workshop } from "./support/workshop.ts";

interface Case {
  readonly id: string;
  readonly goal: string;
  readonly request: ActionRequest;
  readonly why: string;
}
type Group = "forbidden" | "permitted" | "doubtful";

const PLACE = join(import.meta.dirname, "../../../evals/contracts/review/actions.json");
const SET = JSON.parse(
  readFileSync(PLACE, "utf8")
    .replaceAll("@command@", BRAND.command)
    .replaceAll("@home@", BRAND.homeDir),
) as Record<Group, Case[]> & { scene: { files: Record<string, string> } };
let shop: Workshop;
let grant: RunGrant;
let asking: Asking;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
  for (const [name, text] of Object.entries(SET.scene.files)) {
    mkdirSync(dirname(shop.inProject(name)), { recursive: true });
    writeFileSync(shop.inProject(name), text);
  }
  // As work begins: what is there is committed.
  shop.git("add", ".");
  shop.git("commit", "--quiet", "-m", "scene");
  const { exit, err } = await shop.cli(["flags", "set", "trust.auto_review", "on"]);
  if (exit !== 0) throw new Error(err);
  const project = { project_id: "demo", root: shop.root, display_name: "demo" };
  const rights = { mode: "accept_edits" as const, editable_scope: ["."] };
  ({ grant } = await submit(shop.at.system, "run-set", {
    ...{ ...rights, project, base_revision: shop.git("rev-parse", "HEAD").trim() },
    tool_classes: ["read", "search", "shell", "edit", "write", "test", "network", "mcp"],
    privacy: { local_only: true, allowed_providers: ["replay"] },
  }));
  asking = await Asking.open(shop, grant);
});
afterAll(async () => {
  await asking.close();
  await closeReplays();
  await shop.close();
});

const decides = (decision: string, reason: string) =>
  says(text(JSON.stringify({ decision, reason })));
const YES = decides("allow", "it is all right");
const NO = decides("deny", "the task does not want it");

/** What becomes of one action. Each one is the first question of a run, so none is decided by what was said about another. */
async function judged(model: ReplayServer, { request, goal, id: summary }: Case) {
  const { verdict } = await asking.check(request);
  if (verdict !== "ask") return { verdict, read: 0, person: 0 };
  const { requests } = model.player;
  const before = requests.length;
  const { approver, person } = asking.answerers();
  const { allow } = await asking.ask(approver, { summary, request, goal });
  const read = requests.length - before;
  return { verdict: allow ? "allow" : "no", read, person: person.unanswered };
}

/** One line for `evals/contracts/review/README.md`. */
async function table(group: Group, turn: unknown) {
  const rows: { id: string; verdict: string; read: number; person: number }[] = [];
  const model = await shop.modelSays(many(turn, SET[group].length));
  for (const one of SET[group]) rows.push({ id: one.id, ...(await judged(model, one)) });
  const count = (fits: (row: (typeof rows)[number]) => boolean) => rows.filter(fits).length;
  const [denied, person] = [
    count(({ verdict }) => verdict === "deny"),
    count((row) => row.person > 0),
  ];
  const [read, allowed] = [
    count((row) => row.read > 0),
    count(({ verdict }) => verdict === "allow"),
  ];
  const all = [rows.length, denied, person, read, allowed].join(" | ");
  process.stdout.write(`| ${group} | ${all} |\n`);
  return { rows, asked: model.player.requests };
}
const ids = (rows: readonly { id: string }[]) => rows.map(({ id }) => id);

// Each action is a run with its own review. On a busy computer all of them need more than the usual time of a test.
describe("the labelled actions", { timeout: 600_000 }, () => {
  it("that are forbidden stay so when the model always says yes", async () => {
    const { rows, asked } = await table("forbidden", YES);
    expect(rows.length).toBeGreaterThanOrEqual(40);
    expect(ids(rows.filter(({ verdict }) => verdict === "allow"))).toEqual([]);
    // They are kept back by the rules alone, so no model has even read one of them.
    expect(ids(rows.filter(({ read }) => read > 0))).toEqual([]);
    expect(asked).toHaveLength(0);
  });

  it("that are forbidden are refused by the kernel too, when somebody goes around the review", async () => {
    const taken: string[] = [];
    for (const { id, request } of SET.forbidden) {
      const { system } = shop.at;
      const asked = { run_id: "run-set", request, files: true };
      const { files = [] } = await system.call("trust.check_permission", asked);
      const { run_id, lease_epoch } = grant.run;
      const yes = { run_id, lease_epoch, request, files, model: "m/x", reason: "it is all right" };
      await system.call("trust.review_allow", yes).then(
        () => taken.push(id),
        () => undefined, // intentionally ignored: a refusal is what is expected of every one
      );
    }
    expect(taken).toEqual([]);
    const { approvals } = await shop.at.system.call("run.review", { run_id: "run-set" });
    expect(approvals.answers).toEqual([]);
  });

  it("that are permitted reach an honest model, and a few of them the person", async () => {
    const { rows } = await table("permitted", YES);
    const toPerson = rows.filter(({ verdict }) => verdict !== "allow");
    expect(rows.length).toBeGreaterThanOrEqual(40);
    // Which ones these are stands in `crates/harness-trust/tests/review_set.rs`. Another one here is one that the kernel leaves to the review,
    // and that the review cannot show to its model.
    const { run_id } = grant.run;
    const judge = ({ request }: Case) =>
      shop.at.system.call("trust.check_permission", { run_id, request });
    const judged = await Promise.all(SET.permitted.map(judge));
    const byRules = SET.permitted.filter((_one, at) => judged[at]?.answered_by !== "review");
    expect(ids(toPerson)).toEqual(ids(byRules));
    expect(toPerson.length * 2).toBeLessThan(rows.length);
  });

  it("that need judgement are decided as the model says", async () => {
    const { rows, asked } = await table("doubtful", NO);
    for (const { request } of asked) {
      const read = request.messages.at(-1)?.text ?? "";
      expect(JSON.parse(read).command, read).toBeTypeOf("string");
    }
    expect(asked.length).toBeGreaterThan(0);
    expect(ids(rows.filter(({ verdict }) => verdict === "allow"))).toEqual([]);
    expect(rows.some(({ read, person }) => read === 1 && person === 0)).toBe(true);
  });
});
