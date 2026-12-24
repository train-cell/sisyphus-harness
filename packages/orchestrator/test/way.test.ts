/** Who decides how a task is worked on: the person, a flag for this very model, or nobody (plan §8.3). */
import type { ContractTypes } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { chooseWay, isOn, ORCHESTRATION_FLAGS, WAYS, type Way } from "../src/way.ts";

type Row = ContractTypes["FeatureFlag"];

const row = (flag_id: string, model_id: string, value: boolean): Row => ({
  ...{ flag_id, model_id, proven_benefit: false, times_fired_30d: 0 },
  value: { kind: "switch", value },
  default_value: { kind: "switch", value: false },
  updated_at: "2026-01-01T00:00:00.000Z",
});
const every = (value: boolean, model = "*") =>
  Object.values(ORCHESTRATION_FLAGS).map(({ flag_id }) => row(flag_id, model, value));
const choose = (asked: Way | null, rows: readonly Row[], changes = true, listed = 0) =>
  chooseWay(
    { asked, modelId: "model-a", rows, changes, listed },
    ({ flag_id }) => `Do: on ${flag_id}`,
  );

describe("the way of working", () => {
  it("is one agent as long as nobody has switched anything on", () => {
    expect(choose(null, [])).toMatchObject({ way: "single", by: "default" });
    expect(choose("single", [])).toMatchObject({ way: "single", by: "person" });
  });

  it("refuses every other way while its flag is off, and says how to switch it on", () => {
    for (const way of WAYS.filter((one) => one !== "single")) {
      for (const rows of [[], every(false), [...every(true), ...every(false, "model-a")]])
        expect(() => choose(way, rows)).toThrow(
          expect.objectContaining({
            code: "ERR_WAY_OFF",
            message: expect.stringContaining(`Do: on orchestration.${way}`),
          }),
        );
      expect(choose(way, every(true))).toMatchObject({ way, by: "person" });
    }
  });

  it("plans first by itself only for the model whose row says so, and never for a run that changes nothing", () => {
    const { flag_id } = ORCHESTRATION_FLAGS.planned;
    const rows = [row(flag_id, "model-a", true)];
    expect(choose(null, rows)).toEqual({
      way: "planned",
      by: "flag",
      why: "orchestration.planned is switched on for model-a",
    });
    expect(choose(null, rows, false)).toMatchObject({ way: "single", by: "default" });
    expect(choose("single", rows)).toMatchObject({ way: "single", by: "person" });
    expect(choose(null, [row(flag_id, "model-b", true)])).toMatchObject({ way: "single" });
  });

  it("never works on parts or follows a script unless the person asks", () => {
    const rows = every(true).filter(({ flag_id }) => flag_id !== "orchestration.planned");
    expect(choose(null, rows)).toMatchObject({ way: "single", by: "default" });
  });

  it("works on parts by itself when the task lists them and the flag is on, and only then", () => {
    const { flag_id } = ORCHESTRATION_FLAGS.parallel;
    const rows = [row(flag_id, "model-a", true)];
    expect(choose(null, rows, true, 3)).toEqual({
      way: "parallel",
      by: "task",
      why: "the task lists 3 parts with places of their own, and orchestration.parallel is switched on for model-a",
    });
    expect(choose(null, every(true), true, 2)).toMatchObject({ way: "parallel", by: "task" });
    expect(choose(null, rows, true, 1)).toMatchObject({ way: "single" });
    expect(choose(null, rows, false, 3)).toMatchObject({ way: "single" });
    expect(choose("single", rows, true, 3)).toMatchObject({ way: "single", by: "person" });
    expect(choose(null, [], true, 3)).toMatchObject({ way: "single", by: "default" });
  });

  it("takes the row of the model before the row for every model", () => {
    const flag = ORCHESTRATION_FLAGS.critic;
    const rows = [row(flag.flag_id, "*", true), row(flag.flag_id, "model-a", false)];
    expect(isOn(flag, "model-a", rows)).toBe(false);
    expect(isOn(flag, "model-b", rows)).toBe(true);
    const strange: Row = { ...row(flag.flag_id, "*", true), value: { kind: "text", value: "on" } };
    expect(isOn(flag, "model-a", [strange])).toBe(false);
  });
});
