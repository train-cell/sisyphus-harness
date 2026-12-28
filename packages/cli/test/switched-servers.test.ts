/**
 * The servers of a task while it works, across the runs of its agents (plan M8.2, D96). Each run has real servers under a real kernel; the
 * servers are programs of the tests.
 */
import type { Approver } from "@harness/tools";
import { afterEach, describe, expect, it } from "vitest";
import {
  closeServers,
  type McpWorld,
  program,
  withServers,
} from "../../mcp/test/support/servers.ts";
import { TaskServers } from "../src/work/task-servers.ts";

describe("the servers of a task that works", () => {
  afterEach(closeServers);
  const signal = () => new AbortController().signal;
  const kinds = (at: McpWorld) => at.servers.status().map(({ state }) => state);

  it("are switched together, and one that begins later has them as the person left them", async () => {
    const task = new TaskServers(["old"]);
    const [one, two] = [
      await withServers([program().settings]),
      await withServers([program().settings]),
    ];
    const isGone = task.add(one.servers);
    task.add(two.servers);
    expect(await task.setOn("demo", false, signal())).toMatchObject({ ok: true });
    expect([kinds(one), kinds(two)]).toEqual([["off"], ["off"]]);
    expect(task.off).toEqual(["old", "demo"]);
    isGone();
    expect(await task.setOn("demo", true, signal())).toMatchObject({ ok: true });
    expect([kinds(one), kinds(two)]).toEqual([["off"], ["ready"]]);
    expect(task.off).toEqual(["old"]);
    // No run of the task has it, and a run that begins later still knows.
    expect(await task.setOn("other", false, signal())).toBeNull();
    expect(task.off).toEqual(["old", "other"]);
  });

  it("say what went wrong in one of them, also when the others did well", async () => {
    let asked = 0;
    // stands in: a person who says yes once and then no.
    const approver: Approver = {
      ask: async () => {
        asked += 1;
        return asked === 1 ? { yes: true } : { yes: false, reason: "not now" };
      },
    };
    const task = new TaskServers();
    task.add((await withServers([program().settings])).servers);
    task.add((await withServers([program().settings], { approver })).servers);
    const again = await task.again("demo", signal());
    expect(again).toMatchObject({ ok: false });
    expect(await task.again("other", signal())).toBeNull();
  });
});
