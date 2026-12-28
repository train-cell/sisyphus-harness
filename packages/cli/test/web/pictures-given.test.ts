/**
 * A picture that a person puts into a message field of the Studio or of the phone (plan §14, H15): the server looks at its size and its kind, makes
 * it anew from its points and keeps it, and a message names it. The server, the kernel, the maker of pictures and the record are real.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { type Begun, type GivenPicture, MOST_GIVEN_BYTES } from "@harness/bff/wire";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Phone, typeWords } from "../../../bff/test/support/home.ts";
import { type Answer, codeOf, dataOf } from "../../../bff/test/support/web.ts";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { writePng } from "../../../tools/src/files/picture/png.ts";
import { type PageInside, pageInside } from "../support/page-inside.ts";
import { Workshop } from "../support/workshop.ts";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });
let shop: Workshop;
let page: PageInside | undefined;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  await page?.close();
  page = undefined;
  await closeReplays();
  rmSync(join(shop.at.home, "pasted"), { recursive: true, force: true });
});
afterAll(() => shop.close());

const shot = (width = 40, height = 30) =>
  writePng({ width, height, data: new Uint8Array(width * height * 4).fill(200) });
const letters = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const command = () => ({ command_id: randomUUID() });
type Scene = Awaited<ReturnType<Workshop["scene"]>>;
const heard = (server: Scene) =>
  server.player.requests.map(({ request }) => request.messages.map((one) => one.text).join("\n"));
const kept = () => {
  const folder = join(shop.at.home, "pasted");
  return existsSync(folder) ? readdirSync(folder) : [];
};
/** Nobody asks this model for it. */
const NOTHING = [says(text("Κανείς."))];
type Ask = (path: string, body: object) => Promise<Answer>;

/** The person at the computer, and a paired phone that may act or only reads. */
async function opened(turns: Parameters<Workshop["scene"]>[0], more = {}) {
  const model = await shop.scene(turns, more);
  shop.sees(2_000);
  page = await pageInside(shop);
  const { owner, server, certificate } = page;
  const phoneOf = async (acts_for_owner: boolean): Promise<Ask> => {
    const { words } = dataOf<{ words: string }>(
      await owner.post("/devices/pair", { acts_for_owner }),
    );
    const paired = await typeWords(server, certificate, words, `phone ${acts_for_owner}`);
    expect(paired.status, paired.text).toBe(201);
    const phone = new Phone(server, certificate, paired);
    return (path, body) => phone.ask("POST", path, { ...command(), ...body });
  };
  const studio: Ask = (path, body) => owner.post(path, { ...command(), ...body });
  return { model, studio, phoneOf };
}
const given = async (ask: Ask, bytes: Uint8Array = shot()): Promise<GivenPicture> => {
  const answer = await ask("/pictures", { picture: letters(bytes) });
  expect(answer.status, answer.text).toBe(201);
  return dataOf<GivenPicture>(answer);
};
const requests = (server: Scene, count: number) =>
  expect.poll(() => server.player.requests.length, { timeout: 60_000 }).toBe(count);
const ended = (session_id: string, count: number) =>
  expect
    .poll(
      async () => {
        const { runs } = await shop.at.system.call("run.list", { session_id });
        const { runs: open } = await shop.at.system.call("run.list", { session_id, open: true });
        return runs.length - open.length;
      },
      { timeout: 60_000 },
    )
    .toBe(count);

describe("a picture in a message field", () => {
  it("goes with a new task, with the words to one that works, and with the next message of the conversation", async () => {
    let go: () => void = () => undefined;
    const held = new Promise<void>((done) => {
      go = done;
    });
    // The first answer has no end until then, so the task works while more is said to it.
    const { model, studio } = await opened(
      [says(text("Ένα"), text(".", 1)), says(text("Δύο.")), says(text("Τρία."))],
      { sleep: () => held },
    );
    const [first, second, third] = [
      await given(studio),
      await given(studio, shot(50, 20)),
      await given(studio, shot(30, 60)),
    ];
    const begun = await studio("/runs", { goal: "Δες την", mode: "ask", pictures: [first.id] });
    expect(begun.status, begun.text).toBe(201);
    const { session_id } = dataOf<Begun>(begun);
    await requests(model, 1);
    expect(heard(model)[0]).toContain(`Δες την [picture 1: 40 × 30 · ${first.id}]`);
    expect(heard(model)[0]).toContain("[image]");
    const wish = { text: "Και αυτήν", pictures: [second.id] };
    // Another task does not begin beside it, and the answer says who can be told instead.
    const beside = await studio(`/sessions/${session_id}/messages`, wish);
    expect([beside.status, codeOf(beside)]).toEqual([409, "ERR_RUN_OPEN"]);
    const steered = await studio(`/sessions/${session_id}/steer`, wish);
    expect(steered.status, steered.text).toBe(200);
    go();
    await ended(session_id, 1);
    expect(heard(model)[1]).toContain(`Και αυτήν [picture 1: 50 × 20 · ${second.id}]`);
    expect(heard(model)[1]?.split("[image]")).toHaveLength(3);
    // Without a word the picture is the message, and one that is named twice goes once.
    const said = await studio(`/sessions/${session_id}/messages`, {
      text: "",
      pictures: [third.id, first.id, third.id],
    });
    expect(said.status, said.text).toBe(201);
    await ended(session_id, 2);
    expect(heard(model)[2]).toContain(
      `[picture 1: 30 × 60 · ${third.id}] [picture 2: 40 × 30 · ${first.id}]`,
    );
    expect(heard(model)[2]).not.toContain("[picture 3");
  });

  it("goes from a phone that may act, and a phone that only reads gives this computer no work", async () => {
    const { model, studio, phoneOf } = await opened([says(text("Ένα.")), says(text("Δύο."))]);
    const begun = dataOf<Begun>(await studio("/runs", { goal: "Αρχή", mode: "ask" }));
    await ended(begun.session_id, 1);
    const [reader, acting] = [await phoneOf(false), await phoneOf(true)];
    const refused = await reader("/pictures", { picture: letters(shot()) });
    expect([refused.status, codeOf(refused)]).toEqual([403, "ERR_DENIED"]);
    expect(kept()).toEqual([]);
    const answer = await acting("/pictures", { picture: letters(shot()) });
    // Nothing more than this: no name of a file and no folder.
    expect(dataOf<GivenPicture>(answer)).toEqual({
      ...{ id: expect.stringMatching(/^[0-9a-f]{12}$/u), width: 40, height: 30 },
    });
    expect(answer.text).not.toContain(shop.at.home);
    const { id } = dataOf<GivenPicture>(answer);
    const at = `/sessions/${begun.session_id}/messages`;
    const sent = await acting(at, { text: "Κι αυτό", pictures: [id] });
    expect(sent.status, sent.text).toBe(201);
    await ended(begun.session_id, 2);
    expect(heard(model)[1]).toContain(`Κι αυτό [picture 1: 40 × 30 · ${id}]`);
    expect(heard(model)[1]).toContain("[image]");
  });

  it("is made anew from its points before it is kept, and a camera's photo may have eight megabytes", async () => {
    const { studio } = await opened(NOTHING);
    const secret = Buffer.from("tEXtcomment\0sent from the balcony");
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(secret));
    const size = Buffer.alloc(4);
    size.writeUInt32BE(secret.length - 4);
    const png = shot();
    const end = png.length - 12;
    const whole = Buffer.concat([
      ...[png.subarray(0, end), size, secret, sum],
      // What stands behind the end of the picture is not read, so this one has exactly the most bytes.
      ...[png.subarray(end), Buffer.alloc(MOST_GIVEN_BYTES - png.length - secret.length - 8)],
    ]);
    expect(whole).toHaveLength(MOST_GIVEN_BYTES);
    const { id } = await given(studio, whole);
    expect(kept()).toEqual([`${id}-40x30.png`]);
    const file = readFileSync(join(shop.at.home, "pasted", `${id}-40x30.png`));
    expect(file.includes("balcony")).toBe(false);
    expect(file.length).toBeLessThan(2_000);
  });
});

describe("what is no picture for a message", () => {
  it.each([
    ["is a text", () => letters(Buffer.from("a letter")), 400, "ERR_PICTURE"],
    ["is damaged", () => letters(shot().subarray(0, 60)), 400, "ERR_PICTURE"],
    ["is no base64", () => "data:image/png;base64,AAAA", 400, "ERR_INVALID_REQUEST"],
    [
      "is larger than eight megabytes",
      () => letters(Buffer.concat([shot(), Buffer.alloc(MOST_GIVEN_BYTES)])),
      413,
      "ERR_TOO_LARGE",
    ],
  ])("is refused when it %s, and nothing is kept", async (_why, picture, status, code) => {
    const { studio, phoneOf } = await opened(NOTHING);
    for (const ask of [studio, await phoneOf(true)]) {
      const refused = await ask("/pictures", { picture: picture() });
      expect([refused.status, codeOf(refused)], refused.text).toEqual([status, code]);
      expect(refused.text).not.toContain(shop.at.home);
    }
    expect(kept()).toEqual([]);
  });

  it("is made one at a time for each session, and the one that was refused may come again", async () => {
    const { studio, phoneOf } = await opened(NOTHING);
    const phone = await phoneOf(true);
    // Large enough that the maker is still at work when the second one comes.
    const [large, other] = [letters(shot(2_400, 2_400)), letters(shot())];
    const both = await Promise.all([
      studio("/pictures", { picture: large }),
      studio("/pictures", { picture: large }),
      phone("/pictures", { picture: other }),
    ]);
    const [one, two, ofPhone] = both.map(({ status }) => status);
    expect([one, two].sort()).toEqual([201, 429]);
    expect(ofPhone).toBe(201);
    expect(codeOf(both[one === 429 ? 0 : 1] as Answer)).toBe("ERR_TOO_MANY");
    await given(studio);
  });

  it("is said before the message goes, when the chosen model gets none", async () => {
    const { studio, phoneOf } = await opened(NOTHING);
    shop.sees(null);
    for (const ask of [studio, await phoneOf(true)]) {
      const refused = await ask("/pictures", { picture: letters(shot()) });
      expect([refused.status, codeOf(refused)]).toEqual([409, "ERR_PICTURE_UNSEEN"]);
    }
    expect(kept()).toEqual([]);
  });

  it("asks the model of the conversation, and not the one that was chosen after it", async () => {
    const { studio } = await opened([says(text("Ένα."))]);
    const { session_id } = dataOf<Begun>(await studio("/runs", { goal: "Αρχή", mode: "ask" }));
    await ended(session_id, 1);
    const place = join(shop.at.home, "config", "models.json");
    const file = JSON.parse(readFileSync(place, "utf8"));
    const [provider] = file.providers;
    const [sees] = provider.models;
    provider.models = [sees, { ...sees, id: "blind", most_tokens_per_picture: null }];
    shop.models({ ...file, default: `${provider.id}/blind` });
    const picture = letters(shot());
    expect(codeOf(await studio("/pictures", { picture }))).toBe("ERR_PICTURE_UNSEEN");
    expect((await studio("/pictures", { picture, session_id })).status).toBe(201);
    const unknown = await studio("/pictures", { picture, session_id: "session-that-is-not-there" });
    expect(unknown.status).toBe(404);
  });

  it("begins nothing: one that is not kept any more, nine of them, and something else than a name of ours", async () => {
    const { model, studio } = await opened(NOTHING);
    const { id } = await given(studio);
    const wrong: readonly (readonly [unknown, number, string])[] = [
      [["0123456789ab"], 409, "ERR_PICTURE_GONE"],
      [[id, "0123456789ab"], 409, "ERR_PICTURE_GONE"],
      [Array.from({ length: 9 }, (_, nth) => `${nth}`.padStart(12, "0")), 400, "ERR_MANY_PICTURES"],
      [["../../config"], 400, "ERR_INVALID_REQUEST"],
      [id, 400, "ERR_INVALID_REQUEST"],
      [[7], 400, "ERR_INVALID_REQUEST"],
    ];
    for (const [pictures, status, code] of wrong) {
      const refused = await studio("/runs", { goal: "Δες", mode: "ask", pictures });
      expect([refused.status, codeOf(refused)], JSON.stringify(pictures)).toEqual([status, code]);
    }
    // A file that somebody has changed is not what the person gave.
    const [name = ""] = kept();
    writeFileSync(join(shop.at.home, "pasted", name), shot(41, 30));
    const changed = await studio("/runs", { goal: "Δες", mode: "ask", pictures: [id] });
    expect(codeOf(changed)).toBe("ERR_PICTURE_GONE");
    // Without a picture a message still has words.
    const empty = await studio("/runs", { goal: "", mode: "ask", pictures: [] });
    expect(codeOf(empty)).toBe("ERR_INVALID_REQUEST");
    expect(model.player.requests).toHaveLength(0);
  });
});
