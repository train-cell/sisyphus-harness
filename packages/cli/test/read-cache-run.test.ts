/**
 * The read cache in a whole run (plan H6): a file is given from memory only while it is as it was, and what is no file of the project is asked
 * again each time. The program, the kernel, git and the files are real, and only the model is played.
 */
import { existsSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { heardOf } from "./support/heard.ts";
import { atTerminal } from "./support/stand-ins.ts";
import { Workshop } from "./support/workshop.ts";

const CACHE = "context.read_cache";
let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  expect((await shop.cli(["flags", "set", CACHE, "on"])).exit).toBe(0);
});
afterEach(closeReplays);
afterAll(() => shop.close());

const END = says(text("Έτοιμο."));
/** The model takes a moment before it calls, and in this moment the test does something. */
const later = (id: string, tool: string, values: unknown) =>
  calls(text("Ξανά.", 1), call(id, tool), args(values));

/** A project in which git ignores `out/`, with everything else in a commit. */
async function ignoring(turns: unknown[], meanwhile: () => Promise<void> | void) {
  const server = await shop.scene(turns, { sleep: async () => meanwhile() });
  writeFileSync(shop.inProject(".gitignore"), "/out.txt\n/go\n");
  shop.git("add", "-A");
  shop.git("commit", "-qm", "ignores");
  return server;
}

/** What the model was told by the results of its calls, in their order. */
const toldBy = (server: {
  player: { requests: readonly { request: { messages: { role: string; text?: string }[] } }[] };
}) =>
  (server.player.requests.at(-1)?.request.messages ?? [])
    .filter(({ role }) => role === "tool")
    .map((message) => message.text ?? "");

/** How often the cache has answered in the newest run. */
async function answered(run: { json(): unknown }): Promise<number> {
  const { run_id } = run.json() as { run_id: string };
  const used = await heardOf(shop.at.system, run_id);
  return used?.flags.find(({ flag_id }) => flag_id === CACHE)?.times ?? 0;
}

describe("with the read cache on", () => {
  it("a file that git ignores is read again when somebody has changed it, and comes from memory when nobody has", async () => {
    let moments = 0;
    const read = { path: "out.txt" };
    const server = await ignoring(
      [
        calls(call("c1", "read"), args(read)),
        later("c2", "read", read),
        later("c3", "read", read),
        END,
      ],
      () => {
        moments += 1;
        if (moments === 1) writeFileSync(shop.inProject("out.txt"), "δεύτερο\n");
      },
    );
    writeFileSync(shop.inProject("out.txt"), "πρώτο\n");
    const ran = await shop.cli(["run", "Διάβασε", "--json"]);
    expect(ran.exit, ran.err).toBe(0);
    const [first, second, third] = toldBy(server);
    expect(first).toContain("πρώτο");
    expect(second).toContain("δεύτερο");
    expect(third).toBe(second);
    expect(moments).toBe(2);
    expect(await answered(ran)).toBe(1);
  });

  it("a background job that is asked about twice is looked at twice, though no file has changed", async () => {
    const jobs = async () =>
      ((await shop.cli(["jobs", "--json"])).json() as { state: string; title: string }[]).filter(
        ({ title }) => title.includes("go"),
      );
    const list = { action: "list" };
    const server = await ignoring(
      [
        calls(
          call("c1", "bash"),
          args({ command: "while [ ! -e go ]; do sleep 0.1; done", background: true }),
        ),
        calls(call("c2", "job"), args(list)),
        later("c3", "job", list),
        END,
      ],
      async () => {
        writeFileSync(shop.inProject("go"), "");
        for (const until = Date.now() + 20_000; Date.now() < until; ) {
          const found = await jobs();
          if (found.length > 0 && found.every(({ state }) => state === "ended")) return;
        }
        throw new Error("the job did not end");
      },
    );
    const ran = await shop.cli(["run", "Ξεκίνα", "-m", "accept-edits"], atTerminal());
    expect(ran.exit, ran.err).toBe(0);
    expect(existsSync(shop.inProject("go"))).toBe(true);
    const [, before, after] = toldBy(server);
    expect(before).toContain(" running ");
    expect(after).toContain(" ended ");
  });
});
