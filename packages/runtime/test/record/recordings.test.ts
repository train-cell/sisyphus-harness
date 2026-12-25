/** Recorded events stay for a short while and then they are gone (plan §9.2). */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KEPT_MS, Recordings } from "../../src/record/recordings.ts";
import { TestClock } from "../support/contract.ts";
import { click, END, events, HEADER, inApp } from "./support.ts";

/** Its timers stand still while the computer sleeps, as the ones of Node do. The time of day goes on. */
class SleepyClock extends TestClock {
  #slept = 0;
  override now(): number {
    return super.now() + this.#slept;
  }
  sleeps(ms: number): void {
    this.#slept += ms;
  }
}

let home: string;
let clock: SleepyClock;
const open: Recordings[] = [];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "recordings-"));
  clock = new SleepyClock();
});
afterEach(() => {
  for (const one of open.splice(0)) one.close();
  rmSync(home, { recursive: true, force: true });
});

const folder = () => join(home, "recordings");
const files = () => (existsSync(folder()) ? readdirSync(folder()).sort() : []);
async function recordings(
  onProblem: (error: unknown) => void = (error) => expect.fail(String(error)),
) {
  const made = await Recordings.open(home, { clock, onProblem });
  open.push(made);
  return made;
}
async function recorded(into: Recordings, id: string): Promise<void> {
  const file = await into.begin({
    ...HEADER,
    recording_id: id,
    started_at: new Date(clock.now()).toISOString(),
  });
  for (const event of events(...inApp("Shop", "List"), click("Export"), END)) await file.add(event);
  await file.close();
}

describe("the events of a recording", () => {
  it("can be read by their owner alone, and come back as they were", async () => {
    const all = await recordings();
    await recorded(all, "rec-one");
    expect(statSync(folder()).mode & 0o777).toBe(0o700);
    expect(statSync(join(folder(), "rec-one.jsonl")).mode & 0o777).toBe(0o600);
    const { header, events: read, isWhole } = await all.read("rec-one");
    expect(header.recording_id).toBe("rec-one");
    expect(read).toHaveLength(4);
    expect(isWhole).toBe(true);
  });

  it("are gone after 24 hours, while the program runs and without anybody asking", async () => {
    const all = await recordings();
    await recorded(all, "rec-one");
    clock.pass(KEPT_MS - 60_000);
    await recorded(all, "rec-two");
    await all.settled();
    expect(files()).toEqual(["rec-one.jsonl", "rec-two.jsonl"]);
    clock.pass(60_000);
    await all.settled();
    expect(files()).toEqual(["rec-two.jsonl"]);
    await expect(all.read("rec-one")).rejects.toMatchObject({ code: "ERR_RECORD_GONE" });
  });

  it("are gone by the clock of the wall, also when the computer slept and the timers with it", async () => {
    const all = await recordings();
    await recorded(all, "rec-one");
    // The time goes on and no timer does: a computer that sleeps.
    clock.sleeps(KEPT_MS);
    await expect(all.read("rec-one")).rejects.toMatchObject({ code: "ERR_RECORD_GONE" });
    expect(files()).toEqual([]);
    await recorded(all, "rec-two");
    clock.sleeps(KEPT_MS);
    // Awake again. The rest of a timer that has slept too would be another day.
    clock.pass(10 * 60_000);
    await all.settled();
    expect(files()).toEqual([]);
  });

  it("are gone at the next start when no program ran at that time, and one that is younger still ends in time", async () => {
    const first = await recordings();
    await recorded(first, "rec-one");
    clock.pass(3_600_000);
    await recorded(first, "rec-two");
    first.close();
    clock.pass(KEPT_MS - 3_600_000);
    const next = await recordings();
    expect(files()).toEqual(["rec-two.jsonl"]);
    clock.pass(3_600_000);
    await next.settled();
    expect(files()).toEqual([]);
  });

  it("never outlive their day because of a broken file or of a clock that was wrong", async () => {
    mkdirSync(folder(), { mode: 0o700 });
    const broken = join(folder(), "rec-broken.jsonl");
    writeFileSync(broken, '{"record":1,"recordi');
    utimesSync(broken, (clock.now() - KEPT_MS) / 1000, (clock.now() - KEPT_MS) / 1000);
    const future = {
      ...HEADER,
      recording_id: "rec-future",
      started_at: "2999-01-01T00:00:00.000Z",
    };
    writeFileSync(join(folder(), "rec-future.jsonl"), `${JSON.stringify(future)}\n`);
    writeFileSync(join(folder(), "notes of somebody.txt"), "stays");
    await recordings();
    expect(files()).toEqual(["notes of somebody.txt"]);
  });

  it("are removed once and for all, and a second time is no error", async () => {
    const all = await recordings();
    await recorded(all, "rec-one");
    await all.remove("rec-one");
    await all.remove("rec-one");
    expect(files()).toEqual([]);
  });

  it("are found only by a name that is one, and no link is followed", async () => {
    const all = await recordings();
    await recorded(all, "rec-one");
    const outside = join(home, "outside.jsonl");
    writeFileSync(outside, readFileSync(join(folder(), "rec-one.jsonl")));
    symlinkSync(outside, join(folder(), "rec-link.jsonl"));
    await expect(all.read("rec-link")).rejects.toMatchObject({ code: "ERR_RECORD_GONE" });
    for (const id of ["../outside", "rec-../../outside", "", "REC-ONE"]) {
      await expect(all.read(id)).rejects.toMatchObject({ code: "ERR_RECORD_GONE" });
      await expect(all.remove(id)).rejects.toMatchObject({ code: "ERR_RECORD_GONE" });
    }
    expect(existsSync(outside)).toBe(true);
  });

  it("that cannot be removed are reported, and never quietly kept", async () => {
    const problems: unknown[] = [];
    const all = await recordings((error) => problems.push(error));
    await recorded(all, "rec-one");
    rmSync(join(folder(), "rec-one.jsonl"));
    // A folder in its place is nothing that this program made, so it is left alone and named.
    mkdirSync(join(folder(), "rec-one.jsonl"));
    clock.pass(KEPT_MS);
    await all.settled();
    expect(problems).toHaveLength(1);
    await expect(all.remove("rec-one")).rejects.toThrow();
  });
});
