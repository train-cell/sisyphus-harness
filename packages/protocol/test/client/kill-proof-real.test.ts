/**
 * The proof of the repeat rule against the real kernel. Several clients write commands with command IDs while the
 * kernel is killed with SIGKILL at random and started again on the same home. A kill is made only when a call is open,
 * so every counted kill hits work. When the kills are done, the clients finish the commands they have open. Then there
 * is one effect per command, and a repeat of any command gets the answer it got the first time.
 */
import { afterEach, describe, expect, it } from "vitest";

import { KernelClient } from "../../src/client/client.ts";
import {
  killKernel,
  makeHome,
  type RunningKernel,
  removeHomes,
  startKernel,
} from "./support/real-kernel.ts";

const CLIENTS = 4;
const KILLS_REQUIRED = 20;
const KILLS_TARGET = 24;
const CALL_DEADLINE_MS = 30_000;

const running: RunningKernel[] = [];
const clients: KernelClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const kernel of running.splice(0)) await killKernel(kernel);
  await removeHomes();
});

const sleep = (ms: number): Promise<void> =>
  new Promise((done) => {
    setTimeout(done, ms);
  });

const between = (low: number, high: number): number =>
  low + Math.floor(Math.random() * (high - low + 1));

const sourceOf = (commandId: string): string => `https://example.com/kill/${commandId}`;

describe("kill and restart under load, against the real kernel", () => {
  it("one effect per command and the same answer for every repeat, after at least 20 kills in open calls", async () => {
    const home = await makeHome();
    let kernel = await startKernel(home);
    running.push(kernel);
    const reader = await KernelClient.connect({ appHome: home, as: "system" });
    clients.push(reader);
    const writers: KernelClient[] = [];
    for (let index = 0; index < CLIENTS; index += 1) {
      const writer = await KernelClient.connect({ appHome: home, as: "system" });
      clients.push(writer);
      writers.push(writer);
    }

    let open = 0;
    let stopping = false;
    const issued: string[] = [];
    const answers = new Map<string, unknown>();
    const write = async (client: KernelClient, index: number): Promise<void> => {
      for (let n = 0; !stopping; n += 1) {
        const commandId = `kill-${index}-${n}`;
        issued.push(commandId);
        open += 1;
        try {
          const answer = await client.call(
            "ideas.add",
            { command_id: commandId, source_url: sourceOf(commandId), summary: commandId },
            { deadlineMs: CALL_DEADLINE_MS },
          );
          answers.set(commandId, answer);
        } finally {
          open -= 1;
        }
      }
    };
    const workers = Promise.all(writers.map((client, index) => write(client, index)));

    let kills = 0;
    while (kills < KILLS_TARGET) {
      await sleep(between(20, 120));
      // A kill that finds no open call would not test the repeat rule, so the killer waits for one.
      if (open === 0) continue;
      await killKernel(kernel);
      kills += 1;
      kernel = await startKernel(home);
      running.push(kernel);
    }
    stopping = true;
    await workers;
    expect(kills).toBeGreaterThanOrEqual(KILLS_REQUIRED);
    expect(answers.size).toBe(issued.length);

    // One effect per command: every issued command is one idea, and no idea is written twice.
    const summaries: string[] = [];
    let cursor: string | null | undefined;
    do {
      const page = await reader.call("ideas.list", { limit: 200, cursor: cursor ?? null });
      summaries.push(...page.items.map((idea) => idea.summary));
      cursor = page.next_cursor;
    } while (cursor !== null && cursor !== undefined);
    const ours = summaries.filter((summary) => summary.startsWith("kill-"));
    expect(ours).toHaveLength(issued.length);
    expect(new Set(ours).size).toBe(ours.length);

    // The same answer for a repeat of every command, as the first answer gave.
    for (const commandId of issued) {
      const repeat = await reader.call("ideas.add", {
        command_id: commandId,
        source_url: sourceOf(commandId),
        summary: commandId,
      });
      expect(repeat).toEqual(answers.get(commandId));
    }
  }, 300_000);
});
