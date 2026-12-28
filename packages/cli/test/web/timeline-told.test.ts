/**
 * What the Studio and the phone say of a run that only its log said before (plan §14): what went along with the words of the person and what
 * did not, a long wait with its hour, and pictures that have left. The run and its record are real, and the page reads the same events.
 */
import { writeFileSync } from "node:fs";
import type { ContractTypes } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Workshop } from "../support/workshop.ts";

// Loaded by a path in a variable: the web's files need the browser's types, which this package's check does not have.
const TIMELINE = "../../../../apps/web/src/run/timeline.ts";

type Item = { readonly kind: string } & Readonly<Record<string, unknown>>;
interface Read {
  readonly items: readonly Item[];
  readonly doing: { readonly what: string };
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

  it("says how many pictures have left the conversation", async () => {
    const { items } = await pageOf([
      status({ ...retry, reason: "request_too_large", wait_ms: 0, pictures_left: 5 }),
    ]);
    expect(items).toMatchObject([{ remark: "pictures_left", detail: "5" }]);
  });
});
