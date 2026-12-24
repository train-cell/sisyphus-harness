/** Places at a model that answers only so many at once. */
import { describe, expect, it } from "vitest";
import { type Leave, Room } from "../src/crew/room.ts";

const never = new AbortController().signal;
const soon = () => new Promise((done) => setTimeout(done, 10));

describe("a room", () => {
  it("lets in as many as it has places, and then one after the other in the order in which they came", async () => {
    const room = new Room(2);
    const inside: string[] = [];
    const leaves = new Map<string, Leave>();
    const come = (name: string) =>
      void room.enter(never).then((leave) => {
        inside.push(name);
        leaves.set(name, leave);
      });
    for (const name of ["α", "β", "γ", "δ"]) come(name);
    await soon();
    expect(inside).toEqual(["α", "β"]);
    leaves.get("β")?.();
    leaves.get("β")?.();
    await soon();
    expect(inside).toEqual(["α", "β", "γ"]);
    leaves.get("α")?.();
    await soon();
    expect(inside).toEqual(["α", "β", "γ", "δ"]);
  });

  it("forgets whoever stops waiting", async () => {
    const room = new Room(1);
    const leave = await room.enter(never);
    const stop = new AbortController();
    const gone = room.enter(stop.signal);
    const next = room.enter(never);
    stop.abort(new Error("δεν περιμένω"));
    await expect(gone).rejects.toThrow("δεν περιμένω");
    await expect(room.enter(stop.signal)).rejects.toThrow("δεν περιμένω");
    leave();
    (await next)();
    (await room.enter(never))();
  });

  it("has at least one place", () => {
    for (const most of [0, -1, 1.5, Number.NaN]) expect(() => new Room(most)).toThrow(RangeError);
  });
});
