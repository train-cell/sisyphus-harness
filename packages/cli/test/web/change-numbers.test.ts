/**
 * How large a change is, for a list of many of them (M7.4 R1): the same numbers as beside its lines, and not one line of it. Over the real
 * kernel, the real store and the real `web` command.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { Changes, RULE, ruleOf } from "../support/changes.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let ask: Awaited<ReturnType<typeof signedIn>>;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  const changes = await Changes.in(shop);
  const big = Array.from({ length: 2_100 }, (_, at) => `- κανόνας ${at}\n`).join("");
  await changes.taught("lesson-one", RULE, { ...ruleOf("Γράφε σύντομα"), "OLD.md": "παλιό\n" });
  await changes.taught("lesson-two", RULE, { ...ruleOf("Γράφε πιο σύντομα"), "BIG.md": big });
  ask = await signedIn(await startPage(shop));
}, 120_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
});

interface File {
  readonly path: string;
  readonly how: string;
  readonly added: number;
  readonly removed: number;
  readonly lines: readonly unknown[];
  readonly missing: number;
}
async function filesOf(query: string) {
  const said = await ask(`/api/v1/evolve/candidates/lesson-two/change${query}`);
  const text = await said.text();
  const { data } = JSON.parse(text) as { data?: { files: readonly File[] } };
  return { status: said.status, text, files: data?.files ?? [] };
}

it("gives the same files and numbers without a line, and says how many it leaves out", async () => {
  const whole = await filesOf("");
  expect(whole.files.map(({ path, how }) => [path, how]).sort()).toEqual([
    ["BIG.md", "new"],
    ["OLD.md", "deleted"],
    ["RULE.md", "changed"],
  ]);
  // The first time it is counted, and the second time it is remembered. Nobody sees a difference.
  for (const turn of ["first", "second"]) {
    const short = await filesOf("?lines=false");
    expect(short.status, turn).toBe(200);
    expect(short.files, turn).toEqual(
      whole.files.map((file) => ({
        ...file,
        lines: [],
        missing: file.missing + file.lines.length,
      })),
    );
    expect(short.text, turn).not.toContain("κανόνας");
    expect(short.text.length, turn).toBeLessThan(1_000);
  }
  // And whoever asks for the lines after that still gets them.
  expect(await filesOf("?lines=true")).toEqual(whole);
});

it("refuses a word that it does not know, and finds no change where there is none", async () => {
  expect((await filesOf("?lines=few")).status).toBe(400);
  const none = await ask("/api/v1/evolve/candidates/lesson-none/change?lines=false");
  expect(none.status).toBe(404);
});
