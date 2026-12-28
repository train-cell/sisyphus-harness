/** Two Esc on an empty line, with nothing that works, open what `/rewind` offers. One Esc cancels as before (M1.9 f-terminal §2). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeScreens, HERE, opened, settle, startClock } from "./support/screen.ts";
import { KEY } from "./support/virtual.ts";

beforeEach(startClock);
afterEach(closeScreens);

describe("Esc twice on an empty line", () => {
  it("does nothing after one Esc, as before", async () => {
    const at = await opened();
    at.terminal.type(KEY.esc);
    await settle(300);
    expect(at.said).toEqual([]);
  });

  it("opens what /rewind offers after two Esc, close together", async () => {
    const at = await opened();
    at.terminal.type(KEY.esc);
    await settle(300);
    at.terminal.type(KEY.esc);
    await settle(300);
    expect(at.said).toEqual(["submit /rewind"]);
  });

  it("counts two Esc that are far apart as two single ones", async () => {
    const at = await opened();
    at.terminal.type(KEY.esc);
    await settle(2_000);
    at.terminal.type(KEY.esc);
    await settle(300);
    expect(at.said).toEqual([]);
  });

  it("counts a key that is held down as one press", async () => {
    const at = await opened();
    at.terminal.type(KEY.esc);
    await settle(30);
    at.terminal.type(KEY.esc);
    await settle(300);
    expect(at.said).toEqual([]);
  });

  it("starts again after it has opened /rewind: a third Esc is one press", async () => {
    const at = await opened();
    at.terminal.type(KEY.esc);
    await settle(300);
    at.terminal.type(KEY.esc);
    await settle(300);
    at.terminal.type(KEY.esc);
    await settle(300);
    expect(at.said).toEqual(["submit /rewind"]);
  });

  it("does not count when words are in the line, and keeps them", async () => {
    const at = await opened();
    at.terminal.types("μισό");
    at.terminal.type(KEY.esc);
    await settle(300);
    at.terminal.type(KEY.esc);
    await settle(300);
    expect(at.said).toEqual([]);
    expect(at.terminal.screen.text).toContain("μισό");
  });

  it("while a task works, Esc stops it as before and never opens /rewind", async () => {
    const at = await opened();
    at.desk.task = HERE;
    at.terminal.type(KEY.esc);
    await settle(300);
    at.terminal.type(KEY.esc);
    await settle(300);
    expect(at.said[0]).toBe("stop: stops");
    expect(at.said).not.toContain("submit /rewind");
  });
});
