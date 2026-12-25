/**
 * The two kernel refusals that a caller must act on, against the real kernel: a command ID used with other content
 * (ERR_COMMAND_CONFLICT) and an expected state that is not the stored one (ERR_STALE_BASE). Both are answers, so both
 * are typed errors, never repeated, and change nothing.
 */
import { afterEach, describe, expect, it } from "vitest";

import { KernelClient } from "../../src/client/client.ts";
import { CommandConflictError, StaleBaseError } from "../../src/client/errors.ts";
import {
  killKernel,
  makeHome,
  type RunningKernel,
  removeHomes,
  startKernel,
} from "./support/real-kernel.ts";

const running: RunningKernel[] = [];
const clients: KernelClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const kernel of running.splice(0)) await killKernel(kernel);
  await removeHomes();
});

async function connected(): Promise<KernelClient> {
  const home = await makeHome();
  running.push(await startKernel(home));
  const client = await KernelClient.connect({ appHome: home, as: "system" });
  clients.push(client);
  return client;
}

describe("typed kernel errors against the real kernel", () => {
  it("a command ID used with other content is a CommandConflictError, answered and never repeated", async () => {
    const client = await connected();
    const source = "https://example.com/x";
    await client.call("ideas.add", {
      command_id: "cmd-conflict",
      source_url: source,
      summary: "first",
    });

    const error: unknown = await client
      .call("ideas.add", { command_id: "cmd-conflict", source_url: source, summary: "second" })
      .then(
        () => undefined,
        (caught: unknown) => caught,
      );

    expect(error).toBeInstanceOf(CommandConflictError);
    expect(error).toMatchObject({
      code: "ERR_COMMAND_CONFLICT",
      outcome: "answered",
      retry: "never",
    });
    const listed = await client.call("ideas.list", {});
    expect(listed.items.map((idea) => idea.summary)).toEqual(["first"]);
  });

  it("an expected state that is not the stored one is a StaleBaseError, and nothing changes", async () => {
    const client = await connected();
    const idea = await client.call("ideas.add", {
      source_url: "https://example.com/y",
      summary: "stale",
    });

    const error: unknown = await client
      .call("ideas.resolve", { idea_id: idea.idea_id, to: "testing", expected: "adopted" })
      .then(
        () => undefined,
        (caught: unknown) => caught,
      );

    expect(error).toBeInstanceOf(StaleBaseError);
    expect(error).toMatchObject({ code: "ERR_STALE_BASE", outcome: "answered", retry: "never" });
    const listed = await client.call("ideas.list", {});
    expect(listed.items.find((row) => row.idea_id === idea.idea_id)?.state).toBe(idea.state);
  });
});
