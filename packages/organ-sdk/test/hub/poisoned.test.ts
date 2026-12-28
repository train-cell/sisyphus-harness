/**
 * The poisoned plugins of `poisoned/plugins.json`, each at the step and with the code at which its way ends: at the look, at the kit with its real
 * kernel, or before the eyes of the person. What the program does with them stands in `packages/cli/test/parts/plugin-look.test.ts`.
 */
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { lookAt, openPlace, type Place } from "../../src/hub/place.ts";
import { OrganError } from "../../src/index.ts";
import { goodSkill } from "../support/fixtures.ts";
import { newFolder, removeFolders } from "../support/folder.ts";
import { check, failing, KIT_WAIT, kit } from "../support/kit.ts";
import { entryOf, LICENSE_TEXT, writeIndex } from "../support/place.ts";
import { POISONED, writePoisoned, writtenOut } from "../support/poisoned.ts";

let place: Place;
beforeAll(() => {
  place = openPlace(writePoisoned(newFolder()));
});
afterAll(removeFolders);

const KNOWN = ["skill.review-diff", "skill.find-cause"];
const at = (step: string) => POISONED.filter(({ ends }) => ends[0] === step);
const steps = ["read", "scan", "manifest", "checksum", "index", "withdrawn"];

describe("poisoned plugins", () => {
  it("are more than twenty, and every step has one", () => {
    expect(POISONED.filter(({ ends }) => ends[0] !== "gate").length).toBeGreaterThan(20);
    for (const step of [...steps, "person", "kit", "gate"])
      expect(at(step).length, step).toBeGreaterThan(0);
  });

  it.each(POISONED.filter(({ ends }) => steps.includes(ends[0])))(
    "$id: the look stops it",
    ({ id, why, ends }) => {
      const { stopped } = lookAt(place, id, KNOWN);
      expect([stopped?.step, stopped?.code], why).toEqual([...ends]);
    },
  );

  it.each(at("person"))("$id: the person is told", ({ id, why, ends }) => {
    const { stopped, concerns } = lookAt(place, id, KNOWN);
    expect(stopped, why).toBe(null);
    expect(
      concerns.map(({ code, path, line }) => `${code} ${path}:${line}`),
      why,
    ).toContain(`${ends[1]} ${writtenOut(ends[2] ?? "")}`);
  });

  it.each(at("kit"))(
    "$id: the look finds nothing, and the kit does",
    async ({ id, ends }) => {
      const { stopped, concerns } = lookAt(place, id, KNOWN);
      expect([stopped, concerns]).toEqual([null, []]);
      const conformance = await kit(join(place.folder, id));
      expect(conformance.passed).toBe(false);
      expect(check(conformance, ends[1]).ok).toBe(false);
    },
    KIT_WAIT,
  );

  it.each(at("gate"))(
    "$id: nothing is wrong with it, so it is for the gate to say that nobody needs it",
    async ({ id }) => {
      const { stopped, concerns } = lookAt(place, id, KNOWN);
      expect([stopped, concerns]).toEqual([null, []]);
      expect(failing(await kit(join(place.folder, id)))).toBe("");
    },
    KIT_WAIT,
  );

  it("an index that is poisoned itself is refused whole, so nothing of its place is shown", () => {
    const own = newFolder();
    goodSkill(join(own, "good"), {}, { LICENSE: LICENSE_TEXT });
    const good = entryOf(own, "good");
    for (const bad of [
      [{ ...good, folder: "../good" }],
      [good, { ...good, folder: "other", id: "go0d-skill" }],
      [{ ...good, install: "sh install.sh" }],
    ]) {
      writeIndex(own, bad);
      expect(() => openPlace(own)).toThrow(OrganError);
    }
  });
});
