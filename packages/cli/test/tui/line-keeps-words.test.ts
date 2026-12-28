/** Nothing typed in the line is lost: after Ctrl-C the cleared words come back with the arrow up, and Esc keeps them (plan M1.9, §14). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeScreens, opened, settle, startClock } from "./support/screen.ts";
import { KEY } from "./support/virtual.ts";

beforeEach(startClock);
afterEach(closeScreens);

describe("the words of the line", () => {
  it("come back with the arrow up after Ctrl-C has cleared them, and are not sent by themselves", async () => {
    const { terminal, said } = await opened();
    terminal.types("κάτι για αργότερα");
    terminal.type(KEY.ctrlC);
    await settle(400);
    expect(terminal.screen.text).not.toContain("κάτι για αργότερα");
    terminal.type(KEY.up);
    await settle(200);
    expect(terminal.screen.text).toContain("κάτι για αργότερα");
    expect(said.filter((one) => one.startsWith("submit"))).toEqual([]);
  });

  it("stay in the line after Esc, when no task works", async () => {
    const { terminal, said } = await opened();
    terminal.types("ό,τι γράφω");
    terminal.type(KEY.esc);
    await settle(200);
    expect(terminal.screen.text).toContain("ό,τι γράφω");
    expect(said).toEqual([]);
  });
});
