/** How long and how many requests are remembered whose caller has left (plan H9, D42). */
import { SimClock } from "@harness/cron";
import { expect, it } from "vitest";
import { ApiError } from "../../src/openai/errors.ts";
import { LeftRequests } from "../../src/openai/left.ts";

const run = (name: string) => Promise.resolve(name);
const body = (text: string) => Buffer.from(text);

it("remembers a request for an hour, by its token and by every byte of its body", async () => {
  const clock = new SimClock("2026-12-24T07:00:00Z");
  const left = new LeftRequests(clock);
  const name = LeftRequests.nameOf("token", body("Γεια"));
  left.add(name, run("run-1"));
  expect(await left.outcomeOf(name)).toBe("run-1");
  for (const other of [
    LeftRequests.nameOf("token", body("Γεια ")),
    LeftRequests.nameOf("other", body("Γεια")),
    LeftRequests.nameOf("tokenΓ", body("εια")),
  ])
    expect(await left.outcomeOf(other)).toBeNull();
  // A clock that is set by hand does not make it longer or shorter.
  clock.set("2027-12-24T07:00:00Z");
  clock.advance(3_599_999);
  expect(await left.outcomeOf(name)).toBe("run-1");
  clock.advance(1);
  expect(await left.outcomeOf(name)).toBeNull();
});

it("remembers the last two hundred, whoever fills it, and forgets one that never began", async () => {
  const left = new LeftRequests(new SimClock("2026-12-24T07:00:00Z"));
  for (let number = 0; number < 201; number += 1) left.add(`n-${number}`, run(`run-${number}`));
  expect([await left.outcomeOf("n-0"), await left.outcomeOf("n-1")]).toEqual([null, "run-1"]);
  left.add("n-1", run("again"));
  left.add("new", run("run-new"));
  expect([await left.outcomeOf("n-1"), await left.outcomeOf("n-2")]).toEqual(["again", null]);
  left.forget("n-1");
  expect(await left.outcomeOf("n-1")).toBeNull();
  left.add("no run", Promise.resolve(null));
  expect(await left.outcomeOf("no run")).toBeNull();
  // Nobody knows whether this one has begun, and a repeat hears the same.
  const unknown = new ApiError({ status: 503, code: "outcome_unknown", message: "nobody knows" });
  left.add("unknown", Promise.resolve(unknown));
  expect(await left.outcomeOf("unknown")).toBe(unknown);
});
