/**
 * In which order a person reads the changes of a run on the page: as `check-changes --files` says it in the terminal. The page, git, the kernel, its
 * index of the code and the run are real.
 * stands in: the replay server, for a real model, which would cost money.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { OrderView } from "@harness/bff/wire";
import { afterAll, beforeAll, expect, it } from "vitest";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop, writes } from "../support/workshop.ts";

let shop: Workshop;
let ask: Awaited<ReturnType<typeof signedIn>>;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
  ask = await signedIn(await startPage(shop));
}, 120_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
});

const put = (name: string, content: string) => {
  mkdirSync(dirname(shop.inProject(name)), { recursive: true });
  writeFileSync(shop.inProject(name), content);
};
async function orderOf(change: () => void) {
  const said = await shop.cli(["run", "--no-check", "-m", "accept-edits", "--json", "Γράψε"]);
  expect(said.exit, said.screen).toBe(0);
  const { run_id } = said.json() as { run_id: string };
  change();
  const response = await ask(`/api/v1/files/order?run=${run_id}`);
  const { data } = (await response.json()) as { data: OrderView };
  return { ...data, run_id, status: response.status };
}

it("names first what most other files use, then the rest, and last what a program has written", async () => {
  await shop.scene([says(text("Έτοιμο."))]);
  put("src/zone.ts", "export const size = () => 1;\n");
  put("src/side.ts", "export const other = () => 2;\n");
  put("src/one.ts", 'import { size } from "./zone.ts";\nexport const one = () => size();\n');
  put("src/two.ts", 'import { size } from "./zone.ts";\nexport const two = () => size();\n');
  put("src/three.ts", 'import { other } from "./side.ts";\nexport const three = () => other();\n');
  put("pnpm-lock.yaml", "a: 1\n");
  shop.git("add", "--all");
  shop.git("commit", "--quiet", "--message", "before");
  const { files, unknown, status, run_id } = await orderOf(() => {
    put("src/one.ts", 'import { size } from "./zone.ts";\nexport const one = () => size() + 1;\n');
    put("src/side.ts", "export const other = () => 4;\n");
    // Its old text says who used it, also when it is gone.
    rmSync(shop.inProject("src/zone.ts"));
    put("pnpm-lock.yaml", "a: 2\n");
    // The index reads no such file. The others after it are asked about all the same.
    put("data.csv", "a,b\n");
  });
  expect([status, unknown]).toEqual([200, null]);
  expect(files).toEqual([
    { path: "src/zone.ts", place: "used", users: 2 },
    { path: "src/side.ts", place: "used", users: 1 },
    { path: "src/one.ts", place: "alone", users: 0 },
    { path: "data.csv", place: "alone", users: 0 },
    { path: "pnpm-lock.yaml", place: "made", users: null },
  ]);
  // The question to the index is a run for the kernel, and no list of the person shows it.
  const { session_id: run_session } = await shop.at.system.call("run.get", { run_id });
  for (const path of ["/api/v1/runs", "/api/v1/sessions"]) {
    const list = await (await ask(path)).text();
    // The run of the person stands there all the same.
    expect(list).toContain(run_session);
    expect(list).not.toMatch(/Say who uses the files|changes-order-/u);
  }
  expect((await shop.at.system.call("run.list", { open: true, limit: 100 })).runs).toEqual([]);
});

it("says the order also in a folder without git, by the names alone", async () => {
  await shop.scene([
    writes("a.lock.txt", "α\n"),
    writes("yarn.lock", "β\n", "c2"),
    writes("z.txt", "γ\n", "c3"),
    says(text("Έτοιμο.")),
  ]);
  rmSync(join(shop.root, ".git"), { recursive: true });
  const { files, status } = await orderOf(() => {});
  expect([status, files.map(({ path, place }) => [path, place])]).toEqual([
    200,
    [
      ["a.lock.txt", "alone"],
      ["z.txt", "alone"],
      ["yarn.lock", "made"],
    ],
  ]);
});
