/**
 * The flag `tools.shortlist` through the program itself (plan §11.6 E2): its owner switches it on, and the model hears of the fitting tools.
 * The program and the kernel are the real ones. stands in: the replay server, for a real model, which would cost money.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const GOAL = "Say who uses the function `total`, over one hop.";
const HEAD = "These tools may fit this task";

/** What the model reads in its first request, and the tools that it has. */
async function firstRequest(...flags: string[]) {
  const server = await shop.scene([says(text("Nobody."))]);
  for (const flag of ["tools.deferral", "tools.shortlist"]) {
    const value = flags.includes(flag) ? "on" : "off";
    expect((await shop.cli(["flags", "set", flag, value])).exit).toBe(0);
  }
  expect((await shop.cli(["run", GOAL])).exit).toBe(0);
  const request = server.player.requests[0]?.request;
  return {
    texts: request?.messages.map((one) => one.text) ?? [],
    tools: request?.tools.map(({ name }) => name) ?? [],
  };
}

describe("a run of the program", () => {
  it("tells the model the fitting tools before its first answer when both flags are on", async () => {
    const { texts, tools } = await firstRequest("tools.deferral", "tools.shortlist");
    const told = texts.filter((one) => one.includes(HEAD));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('"name":"code_impact"');
    expect(tools).toContain("tool_search");
    expect(tools).not.toContain("code_impact");
  });

  it.each([
    ["only the search", ["tools.deferral"]],
    ["only the list, which finds nothing that the model was not shown", ["tools.shortlist"]],
    ["none of them", []],
  ])("tells nothing with %s", async (_what, flags) => {
    const { texts, tools } = await firstRequest(...flags);
    expect(texts.join("\n")).not.toContain(HEAD);
    expect(tools.includes("code_impact")).toBe(!flags.includes("tools.deferral"));
  });
});
