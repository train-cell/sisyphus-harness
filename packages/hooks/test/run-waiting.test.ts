/** What waits for a run in the line of its session, and the hooks that are asked about it (plan 7.6, H5). Everything but the model is real. */
import { Cancelled } from "@harness/runtime";
import { afterEach, describe, expect, it } from "vitest";
import { SessionMessages } from "../../runtime/src/interaction/messages.ts";
import { args, call, calls } from "../../runtime/test/support/replay.ts";
import { allow, deny } from "./support/acts.ts";
import { END, endRuns, type Given, hooked, type Parts } from "./support/run.ts";
import type { TestHook } from "./support/world.ts";

afterEach(endRuns, 60_000);

const write = calls(call("e1", "write"), args({ path: "src/a.md", text: "α" }));
const noSecrets: TestHook = {
  hook_id: "words",
  event: "UserPromptSubmit",
  act: `if (input.prompt.includes("κωδικός")) { ${deny("ένας κωδικός")} } else { ${allow()} }`,
};

/** stands in: the job itself. Its end stands in the line of the session as the kernel writes it. */
async function jobEnds({ system, contract }: Parts["at"], tail: string): Promise<void> {
  const { run_id, session_id } = contract;
  await system.call("ledger.outbox_enqueue", {
    ...{ target: `session/${session_id}`, key: `job/${run_id}` },
    payload: {
      ...{ kind: "job", job_id: "job-7", run_id, title: "npm test", end: "exited", code: 0 },
      ...{ duration_ms: 1_234, log_bytes: 12, tail },
    },
    next_retry_utc: new Date().toISOString(),
  });
}

/** A run that writes a file. `comes` is called each time that the run looks at the line, with the number of the look. */
const written = async (
  comes: (look: number, line: SessionMessages, at: Parts["at"]) => Promise<void>,
  more: Given = {},
) => {
  let look = 0;
  const lines: SessionMessages[] = [];
  const parts: Parts[] = [];
  const ran = await hooked([noSecrets], {
    turns: [write, END, END],
    ...more,
    prepare: (given) => {
      parts.push(given);
      lines.push(new SessionMessages(given.at.system, given.at.contract.session_id));
      more.prepare?.(given);
    },
    deps: {
      ...more.deps,
      inbox: async () => {
        const [[line], [given]] = [lines, parts];
        if (line === undefined || given === undefined) return [];
        await comes(++look, line, given.at);
        return line.inboxOf(given.at.contract.run_id)();
      },
    },
  });
  const prompts = ran.runner.asked.flatMap(({ input }) => input.prompt ?? []);
  return { ...ran, prompts, waits: async () => (await lines[0]?.waiting()) ?? [] };
};

describe("messages that wait for a run", () => {
  it("are shown to the hooks once, although a change waits for them too, and the end of a job never", async () => {
    // The second look is the one before the change.
    const { at, bodies, prompts, payloads } = await written(async (look, line, world) => {
      if (look !== 2) return;
      await line.steer(world.contract.run_id, "πιο σύντομα");
      await jobEnds(world, "ο κωδικός 0");
    });
    expect(prompts).toEqual([at.contract.goal, "πιο σύντομα"]);
    expect(bodies.at(-1)).toContain("ο κωδικός 0");
    expect(await payloads("prompt_refused")).toEqual([]);
  });

  it("wait for the next task when the run is stopped before a hook has said anything", async () => {
    const stop = new AbortController();
    const { at, prompts, result, payloads, waits } = await written(
      async (look, line, { contract }) => {
        if (look !== 1) return;
        await line.steer(contract.run_id, "πιο σύντομα");
        await line.steer(contract.run_id, "και στα ελληνικά");
      },
      {
        deps: { signal: stop.signal },
        prepare: ({ runner }) => {
          runner.meanwhile = (_id, { prompt }) => {
            if (prompt === "πιο σύντομα") stop.abort(new Cancelled("user"));
          };
        },
      },
    );
    expect(result.receipt.terminal_state).toBe("cancelled");
    expect(await payloads("prompt_refused")).toEqual([]);
    expect(prompts).toEqual([at.contract.goal, "πιο σύντομα"]);
    expect((await waits()).map(({ text }) => text)).toEqual(["πιο σύντομα", "και στα ελληνικά"]);
  });

  it("can be taken back while a hook looks at them, and the run goes on", async () => {
    let id = "";
    const lines: SessionMessages[] = [];
    const { result, bodies, payloads } = await written(
      async (look, line, { contract }) => {
        lines.push(line);
        if (look === 1) id = (await line.steer(contract.run_id, "ο κωδικός είναι 1234")).id;
      },
      {
        prepare: ({ runner }) => {
          runner.meanwhile = async (_id, { prompt }) => {
            if (prompt?.includes("1234")) await lines[0]?.withdraw(id);
          };
        },
      },
    );
    expect(result.receipt.terminal_state).toBe("succeeded");
    expect(bodies.join("")).not.toContain("1234");
    expect(await payloads("prompt_refused")).toEqual([]);
  });
});
