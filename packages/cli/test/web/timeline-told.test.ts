/**
 * What the Studio and the phone say of a run that only its log said before (plan §14): what went along with the words of the person and what
 * did not, a long wait with its hour, and pictures that have left. The run and its record are real, and the page reads the same events.
 */
import { readFileSync, writeFileSync } from "node:fs";
import type { ContractTypes } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Workshop } from "../support/workshop.ts";

// Loaded by a path in a variable: the web's files need the browser's types, which this package's check does not have.
const TIMELINE = "../../../../apps/web/src/run/timeline.ts";

const STAYING = "../../../../apps/web/src/run/staying.ts";
interface Staying {
  alongIn(language: "en" | "el", remark: string, detail: string): string;
}

type Item = { readonly kind: string } & Readonly<Record<string, unknown>>;
interface Read {
  readonly items: readonly Item[];
  readonly doing: { readonly what: string };
  readonly spent: { readonly tokens: number };
}

async function pageOf(events: readonly object[]): Promise<Read> {
  const { NOTHING, reduce } = (await import(TIMELINE)) as {
    NOTHING: Read;
    reduce(before: Read, batch: readonly object[]): Read;
  };
  return reduce(
    NOTHING,
    events.map((event) => ({ type: "event", event })),
  );
}
const status = (payload: object, at = 1) => ({
  ...{ run_seq: at, event_type: "status", ts_utc: "2026-12-28T10:00:00.000Z", payload },
});

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

describe("what went along with the words of the person", () => {
  it("stands in the record and on the page, and so does what did not, with the reason", async () => {
    await shop.scene([says(text("Ναι."))]);
    writeFileSync(shop.inProject("shot.png"), "no picture");
    writeFileSync(shop.inProject(".env"), "KEY=1\n");
    const said = await shop.cli(["run", "Δες το @a.txt, το @.env, το @shot.png και το @πουθενά"]);
    expect(said.exit, said.err).toBe(0);
    const { runs } = (await shop.cli(["history", "--json"])).json() as {
      runs: { run_id: string }[];
    };
    const asked = { run_id: runs[0]?.run_id ?? "", after_seq: 0 };
    const events: ContractTypes["RunEvent"][] = (await shop.at.system.call("run.events", asked))
      .events;
    const { items } = await pageOf(events);
    const remarks = items.filter(({ kind }) => kind === "remark");
    expect(remarks.map(({ remark, detail }) => [remark, detail])).toEqual([
      ["attached", "a.txt"],
      ["not_attached", ".env is not attached: a rule closes it"],
      ["not_attached", expect.stringMatching(/^shot\.png by its name only: .*no pictures/u)],
    ]);
  });

  it("is said in Greek on a Greek page, and a sentence that the page does not know stays as it is", async () => {
    await shop.scene([says(text("Ναι."))]);
    writeFileSync(shop.inProject("shot.png"), "no picture");
    writeFileSync(shop.inProject(".env"), "KEY=1\n");
    writeFileSync(shop.inProject("bytes.bin"), Buffer.from([0, 1, 2]));
    const words = "Δες τα @a.txt, @.env, @shot.png, @bytes.bin, @a.txt:99 και @../elsewhere.txt";
    const said = await shop.cli(["run", words]);
    expect(said.exit, said.err).toBe(0);
    const { runs } = (await shop.cli(["history", "--json"])).json() as {
      runs: { run_id: string }[];
    };
    const asked = { run_id: runs[0]?.run_id ?? "", after_seq: 0 };
    const { items } = await pageOf((await shop.at.system.call("run.events", asked)).events);
    const { alongIn } = (await import(STAYING)) as Staying;
    const inGreek = items
      .filter(({ kind }) => kind === "remark")
      .map(({ remark, detail }) => alongIn("el", String(remark), String(detail)));
    expect(inGreek).toEqual([
      "a.txt",
      ".env: το κλείνει ένας κανόνας",
      "shot.png, μόνο με το όνομα: αυτό το μοντέλο δεν παίρνει εικόνες. Για μοντέλο που βλέπει τις ανοίγεις με `models add … --picture TOKENS`",
      "bytes.bin, μόνο με το όνομα: δεν είναι κείμενο",
      expect.stringMatching(/^a\.txt: δεν υπάρχει γραμμή 99, έχει \d+$/u),
      "../elsewhere.txt: βρίσκεται έξω από το έργο",
    ]);
    const ofServer = "@demo:notes is not attached: the server says no";
    expect(alongIn("el", "not_attached", ofServer)).toBe("@demo:notes: the server says no");
    expect(alongIn("en", "not_attached", ofServer)).toBe(ofServer);
    expect(alongIn("el", "attached", "a.txt, picture 2")).toBe("a.txt, εικόνα 2");
    expect(
      alongIn("el", "not_attached", "picture 1 is not attached: it is not kept any more"),
    ).toBe("εικόνα 1: δεν φυλάσσεται πια");
  });

  it("has no sentence of its own that the Greek page does not know", async () => {
    const { alongIn } = (await import(STAYING)) as Staying;
    const source = readFileSync(new URL("../../src/work/attach.ts", import.meta.url), "utf8");
    const reasons = [...source.matchAll(/ is not attached: ((?:\\`|[^$`])+)`/gu)].map(
      ([, reason = ""]) => reason.replaceAll("\\", ""),
    );
    expect(new Set(reasons).size).toBeGreaterThan(5);
    const left = reasons.filter((reason) =>
      /[a-z]{3}/u.test(
        alongIn("el", "not_attached", `α is not attached: ${reason}`).replaceAll("`read`", ""),
      ),
    );
    expect(left).toEqual([]);
  });

  it("is not said of a message that names nothing", async () => {
    await shop.scene([says(text("Ναι."))]);
    expect((await shop.cli(["run", "Γεια, mail@example.org"])).exit).toBe(0);
    const { runs } = (await shop.cli(["history", "--json"])).json() as {
      runs: { run_id: string }[];
    };
    const asked = { run_id: runs[0]?.run_id ?? "", after_seq: 0 };
    const { events } = await shop.at.system.call("run.events", asked);
    expect(JSON.stringify(events)).not.toContain('"attached"');
  });
});

it("counts what a question of the program beside the conversation has used", async () => {
  const usage = { input_uncached_tokens: 90, input_cached_tokens: 0, output_tokens: 10 };
  const use = { tokens: 100, cost: 0, usage: { ...usage, cost_usd: null } };
  const { items, spent } = await pageOf([
    status({ phase: "aside_asked", turn: 3, most: use }),
    status({ phase: "aside", of: 1, turn: 3, use }, 2),
  ]);
  expect([items, spent.tokens]).toEqual([[], 100]);
});

describe("a request that goes out once more", () => {
  const retry = { phase: "retry", turn: 1, drop_text: true };

  it("is a wait with its hour when the limit of the provider is reached, and no ordinary repeat", async () => {
    const until = "2026-12-28T14:30:00.000Z";
    const { items, doing } = await pageOf([
      status({ ...retry, reason: "provider_quota", wait_ms: 7_200_000, until }),
    ]);
    expect(items).toMatchObject([{ kind: "remark", remark: "waits", until, detail: "" }]);
    expect(doing.what).toBe("waits");
    // A word that is no time is not shown as one.
    const odd = await pageOf([status({ ...retry, reason: "rate_limit", until: "soon" })]);
    expect(odd.items).toMatchObject([{ remark: "retry", detail: "rate limit" }]);
  });

  it("names both keys when another one of the same provider goes on", async () => {
    const takeover = { reason: "provider_rate_limit", wait_ms: 0, key: "own", instead_of: "work" };
    const { items, doing } = await pageOf([status({ ...retry, ...takeover })]);
    expect(items).toMatchObject([{ remark: "other_key", detail: "work → own" }]);
    expect(doing.what).not.toBe("waits");
    const gone = { ...takeover, reason: "provider_not_allowed" };
    const missing = await pageOf([status({ ...retry, ...gone })]);
    expect(missing.items).toMatchObject([{ remark: "no_key", detail: "work → own" }]);
    const until = "2026-12-28T14:30:00.000Z";
    const waits = await pageOf([status({ ...retry, ...gone, wait_ms: 60_000, until })]);
    expect(waits.items).toMatchObject([{ remark: "no_key" }, { remark: "waits", until }]);
    expect(new Set(waits.items.map(({ id }) => id)).size).toBe(2);
  });

  it("says how many pictures have left the conversation", async () => {
    const { items } = await pageOf([
      status({ ...retry, reason: "request_too_large", wait_ms: 0, pictures_left: 5 }),
    ]);
    expect(items).toMatchObject([{ remark: "pictures_left", detail: "5" }]);
  });
});

describe("a look at what became of the changes", () => {
  const remarksOf = async (...payloads: object[]) =>
    (await pageOf(payloads.map((payload, at) => status(payload, at + 1)))).items.map(
      ({ remark }) => remark,
    );

  it("is told when the run has waited for it, and not for a call that was never begun", async () => {
    const seen = { phase: "reconciled", effects: [{ effect_id: "e-1", seen: "not_applied" }] };
    // What a look has found moves the run on. A call that did not begin has left it where it was, and nobody has looked.
    expect(await remarksOf({ state: "reconciling" }, { ...seen, state: "running" })).toEqual([
      "reconciling",
      "reconciled",
    ]);
    expect(await remarksOf(seen)).toEqual([]);
  });
});
