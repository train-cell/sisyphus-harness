import { describe, expect, it } from "vitest";
import { checkQuietHours, quietUntil } from "../../src/schedule/quiet.ts";
import { Zone } from "../../src/schedule/zone.ts";

const night = { start_local: "23:00", end_local: "07:00" };
const noon = { start_local: "14:00", end_local: "17:30" };

function until(quiet: typeof night, zone: string, at: string): string | null {
  const end = quietUntil(quiet, new Zone(zone), Date.parse(at));
  return end === null ? null : new Date(end).toISOString().replace(":00.000Z", "Z");
}

describe("quiet hours", () => {
  it("go over midnight, in the time zone of the job", () => {
    const at = (text: string) => until(night, "Europe/Athens", text);
    expect(at("2026-12-23T20:59:59.999Z")).toBeNull();
    expect(at("2026-12-23T21:00:00Z")).toBe("2026-12-24T05:00Z");
    expect(at("2026-12-24T03:00:00Z")).toBe("2026-12-24T05:00Z");
    expect(at("2026-12-24T04:59:59.999Z")).toBe("2026-12-24T05:00Z");
    expect(at("2026-12-24T05:00:00Z")).toBeNull();
  });

  it("lie within a day too", () => {
    expect(until(noon, "UTC", "2026-12-23T13:59:00Z")).toBeNull();
    expect(until(noon, "UTC", "2026-12-23T14:00:00Z")).toBe("2026-12-23T17:30Z");
    expect(until(noon, "UTC", "2026-12-23T17:30:00Z")).toBeNull();
  });

  it("end when the clock on the wall says so, in the nights when clocks change", () => {
    const at = (quiet: typeof night, text: string) => until(quiet, "Europe/Athens", text);
    // An hour less, then an hour more.
    expect(at(night, "2026-03-28T21:00:00Z")).toBe("2026-03-29T04:00Z");
    expect(at(night, "2026-10-24T20:00:00Z")).toBe("2026-10-25T05:00Z");
    const early = { start_local: "23:00", end_local: "03:30" };
    // 03:30 is left out in spring: the quiet ends with the change.
    expect(at(early, "2026-03-28T22:00:00Z")).toBe("2026-03-29T01:00Z");
    // In autumn 03:30 comes, then 03:00 again: the clock says quiet a second time.
    expect(at(early, "2026-10-24T22:00:00Z")).toBe("2026-10-25T00:30Z");
    expect(at(early, "2026-10-25T00:45:00Z")).toBeNull();
    expect(at(early, "2026-10-25T01:10:00Z")).toBe("2026-10-25T01:30Z");
  });

  it("are not there when none are set", () => {
    expect(quietUntil(null, new Zone("UTC"), 0)).toBeNull();
    expect(quietUntil(undefined, new Zone("UTC"), 0)).toBeNull();
  });

  it("that begin and end at the same time are refused, because they say nothing", () => {
    expect(() => checkQuietHours({ start_local: "22:00", end_local: "22:00" })).toThrow(
      expect.objectContaining({ code: "ERR_CRON_QUIET_HOURS" }),
    );
    expect(() => checkQuietHours(night)).not.toThrow();
  });
});
