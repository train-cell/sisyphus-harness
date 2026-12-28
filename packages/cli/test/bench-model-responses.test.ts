/**
 * `bench model` with a model that is asked in the second form of OpenAI, `/v1/responses`: the exercises are the same ones, with real runs in a
 * real kernel, and the level is the one that this model gets in the form of chat (`bench-model.test.ts`).
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { responsesFront } from "../../runtime/test/support/responses-front.ts";
import { Exams, HANGS, jsonOf, ofFamilies, TELLING } from "./support/exams.ts";
import { strong } from "./support/student.ts";

let exams: Exams;
beforeAll(async () => {
  exams = await Exams.open("7a".repeat(32));
});
afterAll(() => exams.close());

it("a strong model gets level 2 in the second form of OpenAI too", { timeout: HANGS }, async () => {
  const behind = await exams.play(strong);
  const front = await responsesFront(behind.url);
  try {
    const models = [{ id: behind.id, context_window: 128_000 }];
    const provider = { id: "here", dialect: "openai-responses", base_url: front.url, models };
    exams.shop.models({ default: `here/${behind.id}`, providers: [provider] });
    const said = await exams.bench(["--json"]);
    expect(said.exit, said.err).toBe(0);
    const { receipt, level } = jsonOf(said);
    expect(ofFamilies(receipt)).toEqual({
      ...TELLING,
      ...{ small_change: "12/12", no_solution: "12/12", large_change: "12/12" },
    });
    expect(level).toMatchObject({ level: 2, reason: "measured", held_by: [] });
    expect(receipt.speed.tokens_per_second).toBeGreaterThan(50);
    // Every exercise went through the second form, and nothing was asked to stay at the provider.
    expect(front.bodies.length).toBe(behind.answers);
    expect(front.bodies.every(({ store }) => store === false)).toBe(true);
  } finally {
    await front.close();
    expect(await exams.endOfTest()).toEqual([]);
  }
});
