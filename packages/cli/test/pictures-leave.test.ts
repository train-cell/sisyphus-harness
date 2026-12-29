/**
 * A request that is too large because of its pictures (plan §7.3, H8): the oldest pictures leave it, before the conversation is made shorter, and
 * they stay away: the beginning of the later requests is the same again. The command line, the kernel and the record are real.
 */
import { writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MOST_PICTURES } from "../../runtime/src/loop/pictures.ts";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { writePng } from "../../tools/src/files/picture/png.ts";
import { Workshop } from "./support/workshop.ts";

vi.setConfig({ testTimeout: 120_000 });
let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

type Scene = Awaited<ReturnType<Workshop["scene"]>>;
const shots = (count: number) => {
  for (let nth = 0; nth < count; nth += 1)
    writeFileSync(
      shop.inProject(`${nth}.png`),
      writePng({ width: 40 + nth, height: 30, data: new Uint8Array((40 + nth) * 120).fill(255) }),
    );
};
const readings = (from: number, many: number) =>
  Array.from({ length: many }, (_, nth) => from + nth).flatMap((nth) => [
    call(`c${nth}`, "read"),
    args({ path: `${nth}.png` }),
  ]);
const reading = (nth: number) => calls(...readings(nth, 1));
const refused = {
  chunks: [],
  finish: { error: { status: 413, message: "request too large" } },
};
const heard = (server: Scene) =>
  server.player.requests.map(({ request }) => request.messages.map((one) => one.text).join("\n"));
const count = (words: string, of: string) => words.split(of).length - 1;
type Named = { readonly run_id: string };
type Step = { readonly phase?: string };
const GONE = "[A picture stood here.";

describe("pictures that make a request too large", () => {
  it("leave from the oldest on when the provider refuses it, and stay away in every later request", async () => {
    const server = await shop.scene([
      reading(0),
      reading(1),
      reading(2),
      refused,
      calls(call("c9", "read"), args({ path: "a.txt" })),
      says(text("Τρεις άσπρες.")),
    ]);
    shop.sees(1_000);
    shots(3);
    const said = await shop.cli(["run", "Δες τις τρεις", "--no-check"]);
    expect(said.exit, said.err).toBe(0);
    const [, , , whole = "", fewer = "", later = ""] = heard(server);
    expect([count(whole, "[image]"), count(fewer, "[image]")]).toEqual([3, 1]);
    // Their words stay, and the newest picture is still there.
    expect(count(fewer, GONE)).toBe(2);
    expect(fewer).toContain("0.png: a picture, 40 × 30 points");
    expect(fewer.lastIndexOf("[image]")).toBeGreaterThan(fewer.lastIndexOf(GONE));
    expect(later.startsWith(fewer)).toBe(true);
    expect(said.out).toContain("2 pictures have left the conversation");
    // A worker that takes the run over reads the conversation out of these events, so it stands there too, behind the refusal.
    const run_id = ((await shop.cli(["history", "--json"])).json() as { runs: Named[] }).runs[0]
      ?.run_id;
    const { events } = await shop.at.system.call("run.events", {
      run_id: run_id ?? "",
      after_seq: 0,
    });
    const phases = events.map(({ payload }) => payload as Step);
    const at = phases.findIndex(({ phase }) => phase === "retry");
    expect(phases[at]).toMatchObject({ reason: "request_too_large", pictures_left: 2, wait_ms: 0 });
    expect(phases[at + 1]).toMatchObject({ phase: "context", turn: 4 });
  });

  it("leave one after the other, and only then the results of the tools are cut", async () => {
    const server = await shop.scene([
      reading(0),
      reading(1),
      refused,
      refused,
      says(text("Χωρίς εικόνες.")),
    ]);
    shop.sees(1_000);
    shots(2);
    const said = await shop.cli(["run", "Δες τις δύο", "--no-check"]);
    expect(said.exit, said.err).toBe(0);
    expect(
      heard(server)
        .slice(2)
        .map((one) => count(one, "[image]")),
    ).toEqual([2, 1, 0]);
    expect(heard(server).at(-1)).not.toContain("[shortened");
  });

  it("stay when only the newest ones have to have room, because an older one is not sent again and weighs nothing", async () => {
    expect((await shop.cli(["flags", "set", "context.compaction", "off"])).exit).toBe(0);
    const all = MOST_PICTURES + 4;
    const each = Math.floor(100_000 / MOST_PICTURES);
    expect(all * each).toBeGreaterThan(128_000);
    const server = await shop.scene([
      ...[0, all / 2].map((from) => calls(...readings(from, all / 2))),
      says(text("Όλες.")),
    ]);
    shop.sees(each);
    shots(all);
    const said = await shop.cli(["run", "Δες τις όλες", "--no-check"]);
    expect(said.exit, said.err).toBe(0);
    expect(count(heard(server).at(-1) ?? "", "[image]")).toBe(MOST_PICTURES);
    expect(said.err).not.toContain("left the conversation");
  });

  it.each([
    ["when nothing is made shorter by itself", "off", 33_000],
    ["before a summary takes the place of the words", "on", 26_000],
  ])("leave when the window is full, %s", async (_name, compacts, each) => {
    expect((await shop.cli(["flags", "set", "context.compaction", compacts])).exit).toBe(0);
    const server = await shop.scene([
      reading(0),
      reading(1),
      reading(2),
      reading(3),
      says(text("Τέσσερις.")),
    ]);
    // Four of them have no room in the window of 128,000 tokens, or behind the point at which it is made shorter, and three have.
    shop.sees(each);
    shots(4);
    const said = await shop.cli(["run", "Δες τις τέσσερις", "--no-check"]);
    expect(said.exit, said.err).toBe(0);
    expect(heard(server).map((one) => count(one, "[image]"))).toEqual([0, 1, 2, 3, 2]);
    const last = heard(server).at(-1) ?? "";
    expect(last).toContain("Δες τις τέσσερις");
    expect(last).toContain("0.png: a picture");
    expect(said.err).not.toContain("the conversation was shortened");
    expect(said.err).toMatch(/pictures? (?:has|have) left the conversation/u);
  });
});
