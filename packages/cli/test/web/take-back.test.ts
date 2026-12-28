/**
 * The page takes back the one change that a person has read, over the real kernel, the real store and the real `web` command (plan §10.4,
 * M7.4 R2): also an older one with later ones on it, one that is tried out, and one whose files somebody has edited or deleted by hand.
 */
import { chmodSync, existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { Changes, RULE, ruleOf, SETTING, settingOf } from "../support/changes.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let changes: Changes;
let ask: Awaited<ReturnType<typeof signedIn>>;
let count = 0;
const NONE = { id: "", sha256: "", text: "" };
let first = NONE;
let second = NONE;

const file = () => changes.liveFile(RULE, "RULE.md");
const live = () => readFileSync(file(), "utf8");
const edit = (text: string) => {
  chmodSync(file(), 0o644);
  writeFileSync(file(), text);
};
/** A version that was taken back once never comes again, so each one has words of its own. */
async function taught(words: string) {
  const id = `lesson-back-${++count}`;
  const files = ruleOf(`${words} ${count}`);
  return { id, sha256: await changes.taught(id, RULE, files), text: files["RULE.md"] ?? "" };
}

interface Edits {
  readonly drifted: boolean;
  readonly live_sha256: string | null;
  readonly files: { path: string; how: string; lines: { sign: string; text: string }[] }[];
}
async function editsOf(part = RULE): Promise<Edits> {
  const said = await ask(`/api/v1/evolve/edits/${part}`);
  expect(said.status).toBe(200);
  return ((await said.json()) as { data: Edits }).data;
}

async function takeBack(
  { id, sha256 }: { id: string; sha256: string },
  body: Record<string, unknown>,
  part = RULE,
) {
  const said = await ask(`/api/v1/evolve/rollback/${part}`, {
    method: "POST",
    body: {
      command_id: `take-back-${String(++count).padStart(4, "0")}`,
      reason: "OWNER_UNDO",
      candidate_id: id,
      candidate_sha256: sha256,
      ...body,
    },
  });
  const json = (await said.json()) as {
    data?: { status: string; drift_copy: string | null };
    error?: { code: string };
  };
  return { status: said.status, data: json.data, code: json.error?.code };
}
const statusOf = async (id: string) => (await changes.story(id)).status;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  ask = await signedIn(await startPage(shop));
}, 120_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
});
beforeEach(async () => {
  first = await taught("πρώτο");
  second = await taught("δεύτερο");
});

it("an older change goes back with the later ones that the person has read about, and with no other", async () => {
  const third = await taught("τρίτο");
  // The person has seen the second one. The third came after the look, so nothing goes back.
  const refused = await takeBack(first, { later: [second.id] });
  expect([refused.status, refused.code]).toEqual([409, "ERR_LATER_CHANGES"]);
  expect(live()).toBe(third.text);
  expect(await statusOf(first.id)).toBe("promoted");

  const done = await takeBack(first, { later: [second.id, third.id] });
  expect([done.status, done.data?.status]).toEqual([200, "rolled_back"]);
  for (const { id } of [first, second, third]) expect(await statusOf(id)).toBe("rolled_back");
});

it("without a later one named, a change with others on it is refused by the kernel itself", async () => {
  const refused = await takeBack(first, { later: [] });
  expect([refused.status, refused.code]).toEqual([409, "ERR_LATER_CHANGES"]);
  expect(live()).toBe(second.text);
});

it("a change that is still tried out ends, and the part stays as it is", async () => {
  await changes.onTrial("ch-back-trial", SETTING, settingOf(0.6, 3_000));
  const { items } = await shop.at.owner.call("promotion.candidates", {
    artifact_id: SETTING,
    limit: 1,
  });
  const trial = { id: "ch-back-trial", sha256: items[0]?.candidate.candidate_sha256 ?? "" };
  const wrong = await takeBack({ ...trial, sha256: "a".repeat(64) }, { later: [] }, SETTING);
  expect([wrong.status, wrong.code]).toEqual([409, "ERR_STALE_BASE"]);
  const done = await takeBack(trial, { later: [] }, SETTING);
  expect([done.status, done.data?.status]).toEqual([200, "rolled_back"]);
});

it("a change of another part is not found under this one, and nothing goes back", async () => {
  const refused = await takeBack(second, { later: [] }, SETTING);
  expect([refused.status, refused.code]).toEqual([404, "ERR_NOT_FOUND"]);
  expect(live()).toBe(second.text);
});

it("the edits of a person are told in both versions, and a part without edits has none", async () => {
  expect(await editsOf()).toMatchObject({ drifted: false, files: [] });
  edit("δικό μου\n");
  writeFileSync(join(dirname(file()), "ΔΙΚΟ.md"), "νέο αρχείο\n");
  const seen = await editsOf();
  expect(seen.drifted).toBe(true);
  expect(seen.live_sha256).toMatch(/^[0-9a-f]{64}$/);
  const lines = (path: string, sign: string) =>
    seen.files
      .find((one) => one.path === path)
      ?.lines.filter((line) => line.sign === sign)
      .map(({ text }) => text)
      .join("\n");
  expect(lines("RULE.md", "-")).toContain("δεύτερο");
  expect(lines("RULE.md", "+")).toBe("δικό μου");
  expect(lines("ΔΙΚΟ.md", "+")).toBe("νέο αρχείο");
  // Reading writes nothing.
  expect(live()).toBe("δικό μου\n");
  rmSync(join(dirname(file()), "ΔΙΚΟ.md"));
  edit(second.text);
});

it("only the edits that the person has seen are let go: a file that was edited once more stays as it is", async () => {
  edit("πρώτη δική μου\n");
  const seen = await editsOf();
  edit("δεύτερη δική μου\n");
  const refused = await takeBack(second, {
    later: [],
    force_overwrite_drift: true,
    edited_sha256: seen.live_sha256,
  });
  expect([refused.status, refused.code]).toEqual([409, "ERR_STALE_BASE"]);
  expect(live()).toBe("δεύτερη δική μου\n");
  expect(await statusOf(second.id)).toBe("promoted");
  edit(second.text);
});

it("a link in the place of a file is told and never followed", async () => {
  const secret = join(shop.env.APP_HOME ?? "", "not-for-the-page.txt");
  writeFileSync(secret, "κρυφό κείμενο\n");
  chmodSync(dirname(file()), 0o755);
  rmSync(file(), { force: true });
  symlinkSync(secret, file());
  const said = await ask(`/api/v1/evolve/edits/${RULE}`);
  expect(await said.text()).not.toContain("κρυφό");
  rmSync(file());
  writeFileSync(file(), second.text);
});

it("a part with more files than anybody looks through is not compared by half, and no file of it is called deleted", async () => {
  const folder = dirname(file());
  chmodSync(folder, 0o755);
  // They stand before RULE.md in the order of the names, and that one lies there untouched.
  const more = Array.from({ length: 201 }, (_, at) => join(folder, `A-${at}.md`));
  for (const path of more) writeFileSync(path, "x");
  try {
    const said = await ask(`/api/v1/evolve/edits/${RULE}`);
    expect(existsSync(file())).toBe(true);
    expect(await said.text()).not.toContain("deleted");
    expect(said.status).not.toBe(200);
  } finally {
    for (const path of more) rmSync(path);
  }
});

it("files that a person has deleted are named so, and they are let go only when the person says so", async () => {
  chmodSync(dirname(file()), 0o755);
  rmSync(file(), { force: true });
  const seen = await editsOf();
  expect(seen).toMatchObject({ drifted: true });
  expect(seen.files.map(({ path, how }) => [path, how])).toContainEqual(["RULE.md", "deleted"]);
  const refused = await takeBack(second, { later: [] });
  expect([refused.status, refused.code]).toEqual([409, "ERR_HUMAN_DRIFT_DETECTED"]);
  expect(existsSync(file())).toBe(false);
  const done = await takeBack(second, {
    later: [],
    force_overwrite_drift: true,
    edited_sha256: seen.live_sha256,
  });
  expect([done.status, done.data?.status]).toEqual([200, "rolled_back"]);
  expect(live()).toBe(first.text);
});
