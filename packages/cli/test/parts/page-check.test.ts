/**
 * Scenario A3 as the owner meets it (plan §11.5, §12): the check of a page is a tool pack of the harness's own making. It passes the gate,
 * waits for the yes of the owner, is then found and called by a model that has written a page, and goes away with one word. The kernel, the
 * sandbox around the program of the pack, the store, the kit, the gate and the program are the real ones.
 * stands in: the replay server, which says what the test wants, for a real model, which would cost money. The word of the gate is written
 * by the kernel's own function (`Changes`): it stands in for a whole trial of the arena, some two thousand attempts. Everything after the
 * word is the kernel's own work.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { PAGE_CHECK, SAMPLES, type Sample } from "../../../organ-sdk/test/support/pages.ts";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { Changes, folderTexts, TOOL_PACK } from "../support/changes.ts";
import { Workshop } from "../support/workshop.ts";

const PACK = "page-check";
/** The name that the model reads for the tool: the ID of the pack and the name of the tool. */
const TOOL = "organ__page-check__check_page";

let shop: Workshop;
let changes: Changes;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  for (const flag of ["tools.deferral", "tools.grown"]) {
    const on = await shop.cli(["flags", "set", flag, "on"]);
    expect(on.exit, on.out + on.err).toBe(0);
  }
}, 600_000);
afterEach(closeReplays);
afterAll(() => shop.close());

const search = (id: string, input: unknown) => calls(call(id, "tool_search"), args(input));

/** One task in which the model has written these pages and asks whether they may be shown. What the model reads of the check, for each page. */
async function checked(samples: readonly Sample[]): Promise<string[]> {
  const asks = samples.flatMap(({ html, strangers, works }, index) => [
    call(`p-${index + 3}`, "tool_search"),
    args({ call: TOOL, arguments: { html, strangers, works } }),
  ]);
  const server = await shop.modelSays([
    search("p-1", { query: "page" }),
    search("p-2", { load: [TOOL] }),
    calls(...asks),
    says(text("Τέλος.")),
  ]);
  const done = await shop.cli(["run", "Φτιάξε μου μια σελίδα", "-m", "ask", "--json"]);
  expect(done.exit, done.out + done.err).toBe(0);
  const last = server.player.requests.at(-1)?.request.messages ?? [];
  const told = last.flatMap(({ role, text: said }) => (role === "tool" ? [said] : []));
  // The first two are the search for the tool and its loading.
  return told.slice(2);
}

/** The same for one page of the samples, by its name. */
async function check(file: string): Promise<string> {
  const sample = SAMPLES.find((one) => one.file === file);
  if (sample === undefined) throw new Error(`there is no sample ${file}`);
  return (await checked([sample])).join("\n");
}

/** Whether a model is told of the check at all. */
async function isAtHand(): Promise<boolean> {
  const server = await shop.modelSays([says(text("Εντάξει."))]);
  const done = await shop.cli(["run", "Τι έχεις;", "-m", "ask", "--json"]);
  expect(done.exit, done.out + done.err).toBe(0);
  const [first] = server.player.requests;
  return (first?.request.messages ?? []).some(({ text: said }) => said.includes(TOOL));
}

describe("the check of a page as a part that the owner has said yes to", () => {
  it("is not there before the yes, and is found by its words after it", async () => {
    expect(await changes.live(PACK)).toBeNull();
    expect(await isAtHand()).toBe(false);
    await changes.tried("page-check-1", PACK, folderTexts(PAGE_CHECK), TOOL_PACK);
    expect(await changes.live(PACK)).toMatch(/^[0-9a-f]{64}$/);
    expect(await isAtHand()).toBe(true);
  }, 600_000);

  it("says of a right page how many of its controls do something", async () => {
    const told = await check("good/sort.html");
    expect(told, told).toMatch(/"ok":true/);
    expect(told, told).toMatch(/"reacting":[1-9]/);
  });

  it("refuses a page in which the words of a stranger run, and one whose button does nothing, each with its reason", async () => {
    const stranger = await check("bad/mail-in-script.html");
    expect(stranger, stranger).toContain("ERR_PAGE_UNSAFE");
    expect(stranger, stranger).not.toMatch(/"ok":true/);
    const dead = await check("bad/one-is-deaf.html");
    expect(dead, dead).toContain("ERR_PAGE_STATIC");
    expect(dead, dead).not.toMatch(/"ok":true/);
  });

  it("lets every known good page through, and refuses each broken, unsafe and static one with its code", async () => {
    // A good one ends each task, so a check that refuses whatever comes later is seen too.
    const good = SAMPLES.filter(({ code }) => code === null);
    const bad = SAMPLES.filter(({ code }) => code !== null);
    const each = Math.ceil(bad.length / good.length);
    const tasks = good.map((one, index) => [...bad.slice(index * each, (index + 1) * each), one]);
    expect(tasks.flat()).toHaveLength(SAMPLES.length);
    const wrong: string[] = [];
    for (const task of tasks) {
      const answers = await checked(task);
      expect(answers).toHaveLength(task.length);
      for (const [index, { file, code }] of task.entries()) {
        const said = answers[index] ?? "";
        const isRight =
          code === null
            ? said.includes('"ok":true')
            : said.includes(code) && !said.includes('"ok":true');
        if (!isRight) wrong.push(`${file}, wanted ${code ?? "yes"}: ${said.slice(0, 200)}`);
      }
    }
    expect(wrong).toEqual([]);
    // What the plan asks for at least: ten, and of each of the three kinds.
    const codes = bad.map(({ code }) => code);
    for (const kind of ["ERR_PAGE_BROKEN", "ERR_PAGE_UNSAFE", "ERR_PAGE_STATIC"])
      expect(codes).toContain(kind);
    expect(bad.length).toBeGreaterThanOrEqual(10);
  }, 600_000);

  it("goes with one word of the owner, and comes back with one", async () => {
    const off = await shop.cli(["plugin", "off", PACK]);
    expect(off.exit, off.out + off.err).toBe(0);
    expect(await isAtHand()).toBe(false);
    const on = await shop.cli(["plugin", "on", PACK]);
    expect(on.exit, on.out + on.err).toBe(0);
    expect(await check("good/sort.html")).toMatch(/"ok":true/);
  });
});
