/**
 * The page rolls back the promoted version of one part (plan §B, H12), over the real kernel, the real store and the real `web` command.
 * A version that was promoted meanwhile is not taken back; the same command gives the same answer; over changed files a rollback needs the
 * digest that the person has seen, and a file that was edited once more is never written over.
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { policyId, ruleId } from "../../src/parts/rules.ts";
import { Changes, RULE, ruleOf, settingOf } from "../support/changes.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

// Lessons: a cluster that starts with the lesson prefix is a lesson, which the gate does not have to accept first.
const WORDS = ["ένα", "δύο", "τρία", "τέσσερα", "πέντε", "έξι"];
const TEXT = (index: number): string => ruleOf(WORDS[index] ?? "")["RULE.md"] ?? "";

let shop: Workshop;
let changes: Changes;
let ask: Awaited<ReturnType<typeof signedIn>>;
const digests: string[] = [];
const file = () => changes.liveFile(RULE, "RULE.md");
const live = () => readFileSync(file(), "utf8");
const edit = (text: string) => {
  chmodSync(file(), 0o644);
  writeFileSync(file(), text);
};
const rollback = (body: Record<string, unknown>) =>
  ask(`/api/v1/evolve/rollback/${RULE}`, {
    method: "POST",
    body: { reason: "the person asked", ...body },
  });
/** What the page sees before the question: the promoted version of the part, and the state of its edited files (the queue, for one part). */
const look = async (part = RULE): Promise<LookData> => {
  const answer = await ask(`/api/v1/evolve/queue?artifact_id=${part}&status=promoted`);
  expect(answer.status).toBe(200);
  const { data } = (await answer.json()) as {
    data: {
      items: { candidate: { candidate_sha256: string } }[];
      drift: { drifted: boolean; live_sha256: string | null } | null;
    };
  };
  const [promoted] = data.items;
  return {
    candidate_sha256: promoted?.candidate.candidate_sha256 ?? "",
    drifted: data.drift?.drifted ?? false,
    live_sha256: data.drift?.live_sha256 ?? null,
  };
};
const codeIn = async (answer: Response): Promise<string> =>
  ((await answer.json()) as { error: { code: string } }).error.code;

interface LookData {
  readonly candidate_sha256: string;
  readonly drifted: boolean;
  readonly live_sha256: string | null;
}

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  for (const [index, word] of WORDS.slice(0, 4).entries())
    digests.push(await changes.taught(`lesson-page-${index}`, RULE, ruleOf(word)));
  ask = await signedIn(await startPage(shop));
});
afterAll(async () => {
  await stopPages();
  await shop.close();
});

it("a version that was promoted meanwhile is not taken back, and nothing is written", async () => {
  // The person looks at the third version, and a fourth is promoted before the rollback.
  const seen = digests[3] ?? "";
  const meanwhile = await changes.taught("lesson-page-4", RULE, ruleOf(WORDS[4] ?? ""));
  const refused = await rollback({ command_id: "rollback-meanwhile-01", candidate_sha256: seen });
  expect([refused.status, await codeIn(refused)]).toEqual([409, "ERR_STALE_BASE"]);
  expect(live()).toBe(TEXT(4));
  expect(meanwhile).toMatch(/^[0-9a-f]{64}$/);
  digests.push(meanwhile);
});

it("the same command after a rollback gives the stored answer, and one version is taken back once", async () => {
  const promoted = digests[4] ?? "";
  const body = { command_id: "rollback-once-0001", candidate_sha256: promoted };
  const first = await rollback(body);
  expect(first.status).toBe(200);
  const firstText = await first.text();
  expect(live()).toBe(TEXT(3));
  const again = await rollback(body);
  expect(again.status).toBe(200);
  expect(await again.text()).toBe(firstText);
  // Asked a second time, the same command takes nothing more back.
  expect(live()).toBe(TEXT(3));
  expect((await changes.story("lesson-page-4")).status).toBe("rolled_back");
});

describe("over changed files", () => {
  it("looks first with the digest of the edit, refuses without the flag, and with the digest seen it goes through and names the copy", async () => {
    edit("δικό μου\n");
    const seen = await look();
    // The digest of the edited files is the kernel's own (not that of this text), and the copy is kept under it.
    expect(seen).toMatchObject({ candidate_sha256: digests[3], drifted: true });
    expect(seen.live_sha256).toMatch(/^[0-9a-f]{64}$/);
    const plain = await rollback({
      command_id: "rollback-drift-0001",
      candidate_sha256: seen.candidate_sha256,
    });
    expect([plain.status, await codeIn(plain)]).toEqual([409, "ERR_HUMAN_DRIFT_DETECTED"]);
    expect(live()).toBe("δικό μου\n");
    const forced = await rollback({
      command_id: "rollback-drift-0002",
      candidate_sha256: seen.candidate_sha256,
      force_overwrite_drift: true,
      edited_sha256: seen.live_sha256,
    });
    expect(forced.status).toBe(200);
    const answer = (await forced.json()) as { data: { drift_copy: string | null } };
    // The copy of the edits lies in the store of the app home, under the digest of the edit (the command line names it the same way).
    expect(answer.data.drift_copy).toBe(`store/artifacts/${RULE}/drift/${seen.live_sha256}`);
    const copy = join(shop.env.APP_HOME ?? "", answer.data.drift_copy ?? "");
    // The copy is a folder with the edited files, as the command line keeps them.
    expect(readFileSync(join(copy, "RULE.md"), "utf8")).toBe("δικό μου\n");
    expect(live()).toBe(TEXT(2));
  });

  it("an edit made once more in between is refused, and nothing is written over", async () => {
    edit("πρώτη αλλαγή\n");
    const seen = await look();
    const first = seen.live_sha256 ?? "";
    edit("δεύτερη αλλαγή\n");
    const refused = await rollback({
      command_id: "rollback-drift-0003",
      candidate_sha256: seen.candidate_sha256,
      force_overwrite_drift: true,
      edited_sha256: seen.live_sha256,
    });
    expect([refused.status, await codeIn(refused)]).toEqual([409, "ERR_STALE_BASE"]);
    expect(live()).toBe("δεύτερη αλλαγή\n");
    const home = shop.env.APP_HOME ?? "";
    expect(existsSync(join(home, `store/artifacts/${RULE}/drift/${first}`))).toBe(false);
  });

  it("the forced rollback needs the digest the person saw", async () => {
    const refused = await rollback({
      command_id: "rollback-drift-0004",
      candidate_sha256: digests[2] ?? "",
      force_overwrite_drift: true,
    });
    expect(refused.status).toBe(400);
    expect(live()).toBe("δεύτερη αλλαγή\n");
  });
});

interface RollbackCase {
  readonly id: string;
  readonly artifact: string;
  readonly promoted_sha256: string;
  readonly live_sha256: string;
  readonly previous_sha256: string;
  readonly force_overwrite_drift: boolean;
  readonly expect: {
    readonly outcome: "restored" | "refused";
    readonly error: string | null;
    readonly restored_sha256: string | null;
    readonly live_sha256_after: string;
  };
}
/** What the plan wants of a way back (A4). It names each content by a digest alone, so each digest gets a text of its own here. */
const contract = JSON.parse(
  readFileSync(new URL("../../../../evals/contracts/rollback.json", import.meta.url), "utf8"),
) as { cases: RollbackCase[] };

describe("the contract of the way back", () => {
  // The contract names files that this program does not have. A rule or a setting stands for each.
  const cases = contract.cases.map((one) => ({
    ...one,
    part: one.artifact.startsWith("policies/") ? "a setting" : "a rule",
  }));
  it.each(cases)("$id: $part is $expect.outcome", async (one) => {
    const isPolicy = one.part === "a setting";
    // A part of its own for each case.
    const part = isPolicy ? policyId(one.id) : ruleId(one.id);
    const name = isPolicy ? "compaction.json" : "RULE.md";
    const texts = isPolicy
      ? [0.6, 0.7, 0.8].map((ratio) => settingOf(ratio, 1_000))
      : ["πριν", "τώρα", "δικό μου"].map((line) => ruleOf(line));
    const known = [...new Set([one.previous_sha256, one.promoted_sha256, one.live_sha256])];
    const textOf = (sha256: string): string => texts[known.indexOf(sha256)]?.[name] ?? "";
    // A lesson of a person is in use after the yes. A setting has to be tried first.
    const inUse = (id: string, text: string) =>
      isPolicy
        ? changes.tried(`cand-${id}`, part, { [name]: text })
        : changes.taught(`lesson-${id}`, part, { [name]: text });
    await inUse(`${one.id}-1`, textOf(one.previous_sha256));
    const candidate_sha256 = await inUse(`${one.id}-2`, textOf(one.promoted_sha256));
    const at = changes.liveFile(part, name);
    if (one.live_sha256 !== one.promoted_sha256) {
      chmodSync(at, 0o644);
      writeFileSync(at, textOf(one.live_sha256));
    }
    expect(readFileSync(at, "utf8")).toBe(textOf(one.live_sha256));
    const { drifted, live_sha256: edited_sha256 } = await look(part);
    expect(drifted).toBe(one.live_sha256 !== one.promoted_sha256);
    const answer = await ask(`/api/v1/evolve/rollback/${part}`, {
      method: "POST",
      body: {
        ...{ reason: "the person asked", command_id: `contract-${one.id}`, candidate_sha256 },
        ...(one.force_overwrite_drift ? { force_overwrite_drift: true, edited_sha256 } : {}),
      },
    });
    const isRestored = answer.status === 200;
    expect(isRestored ? "restored" : "refused").toBe(one.expect.outcome);
    expect(isRestored ? null : await codeIn(answer)).toBe(one.expect.error);
    const after = readFileSync(at, "utf8");
    expect(after).toBe(textOf(one.expect.live_sha256_after));
    if (one.expect.restored_sha256 !== null) expect(after).toBe(textOf(one.expect.restored_sha256));
  });
});
