/**
 * What the engine has written about a change of the program, through the page's API (plan §10.8 step 10, H10: "a local review bundle"),
 * with the real kernel, the real engine and the real `web` command. The word of the gate comes from the test (`Changes`), and so do the
 * files of the folder: the engine writes them after a whole trial, and `python/tests/harness_evolve/core/test_bundle.py` does that.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Changes, CORE } from "../support/changes.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

const FILE = "packages/context/src/a-note";
const SECRET = "correct-horse-battery";

let shop: Workshop;
let changes: Changes;
let ask: Awaited<ReturnType<typeof signedIn>>;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  await shop.at.owner.call("trust.secret_set", { name: "x", value: SECRET });
  ask = await signedIn(await startPage(shop));
}, 120_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
});

interface Bundle {
  readonly candidate_id: string;
  readonly folder: string;
  readonly report: string;
  readonly state: string;
  readonly why: readonly string[];
}

async function bundleOf(id: string) {
  const response = await ask(`/api/v1/evolve/candidates/${id}/bundle`);
  const json = (await response.json()) as {
    data?: Bundle;
    error?: { code: string; message: string };
  };
  return { status: response.status, data: json.data, error: json.error };
}

const placeOf = (id: string) => join(shop.at.home, "store", "prs", id);

function written(id: string, report: string): void {
  mkdirSync(placeOf(id), { recursive: true });
  writeFileSync(join(placeOf(id), "REPORT.md"), report);
  // What the engine compares with the kernel of now: the gate has never said this.
  const about = { decision: { decision: "accept", checks: [] }, economics: {} };
  writeFileSync(join(placeOf(id), "bundle.json"), `${JSON.stringify(about)}\n`);
}

it("a change that nobody knows, and one without a folder, are not found, and reading writes no folder", async () => {
  expect((await bundleOf("ch-unknown")).error?.code).toBe("ERR_NOT_FOUND");
  await changes.propose(
    "ch-bare",
    "core.note",
    { [`${FILE}.ts`]: "export {};\n" },
    undefined,
    CORE,
  );
  await changes.decide("ch-bare", "accept");
  const bare = await bundleOf("ch-bare");
  expect([bare.status, bare.error?.code]).toEqual([404, "ERR_NOT_FOUND"]);
  expect(bare.error?.message).toContain("bundle");
  expect(existsSync(placeOf("ch-bare"))).toBe(false);
});

it("the report comes with its state, and what no longer fits says why", async () => {
  written("ch-bare", `# What was found out about ch-bare\n\nΚρατά και τον κλάδο. ${SECRET}\n`);
  const { status, data } = await bundleOf("ch-bare");
  expect(status).toBe(200);
  expect(data).toMatchObject({
    candidate_id: "ch-bare",
    folder: "store/prs/ch-bare",
    state: "outdated",
  });
  expect(data?.report).toContain("Κρατά και τον κλάδο.");
  expect(data?.report).not.toContain(SECRET);
  expect(data?.why).toContain("the gate has said something else since then");
}, 60_000);

it("a folder of a change that the gate has refused is out of date, in the words of the engine", async () => {
  await changes.propose(
    "ch-no",
    "core.note-b",
    { [`${FILE}-b.ts`]: "export const b = 1;\n" },
    undefined,
    CORE,
  );
  await changes.decide("ch-no", "reject");
  written("ch-no", "# ch-no\n");
  const { status, data } = await bundleOf("ch-no");
  expect([status, data?.state]).toEqual([200, "outdated"]);
  expect(data?.why).toEqual([expect.stringContaining("the gate has said reject")]);
}, 60_000);

it("a folder without its report is no bundle, and is not called current", async () => {
  mkdirSync(placeOf("ch-damaged"), { recursive: true });
  await changes.propose("ch-damaged", "core.note-c", { [`${FILE}-c.ts`]: "x\n" }, undefined, CORE);
  await changes.decide("ch-damaged", "accept");
  const { status, error } = await bundleOf("ch-damaged");
  expect([status, error?.code]).toEqual([404, "ERR_NOT_FOUND"]);
});
