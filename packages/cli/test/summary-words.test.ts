/**
 * Whose words the summary of a long conversation repeats (plan §7.6, §9.1, D61), in the program itself with the real kernel and a real check.
 * stands in: the replay server, for a real model, which would cost money.
 */
import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { flat } from "./support/team.ts";
import { Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const read = (path: string, id: string) => calls(call(id, "read"), args({ path }));
const END = says(text("Έτοιμο."));
const long = (name: string) =>
  `${Array.from({ length: 150 }, (_, at) => `γραμμή ${at} του αρχείου ${name}`).join("\n")}\n`;

it("a failed check stands there as a note of the program, and the goal as the word of the person", async () => {
  const server = await shop.scene([
    END,
    read("μ1.txt", "c1"),
    read("μ2.txt", "c2"),
    read("μ3.txt", "c3"),
    writes("β.txt", "ναι\n"),
    END,
  ]);
  for (const [flag, value] of [
    ["context.compaction", "on"],
    ["runtime.check_repair", "1"],
  ] as const)
    expect((await shop.cli(["flags", "set", flag, value])).exit).toBe(0);
  const model = { id: "replay-model", context_window: 17_000, max_output_tokens: 1_024 };
  const provider = { id: "replay", dialect: "openai", base_url: `${server.url}/v1` };
  shop.models({
    default: "replay/replay-model",
    providers: [{ ...provider, models: [model] }],
  });
  for (const name of ["μ1", "μ2", "μ3"]) writeFileSync(shop.inProject(`${name}.txt`), long(name));
  const words = ["run", "Φτιάξε το β.txt", "-m", "accept-edits", "--check", "test -f β.txt"];
  const ran = await shop.cli(words);
  expect(ran.exit, flat(ran)).toBe(0);
  expect(flat(ran)).toContain("the conversation was shortened");
  const last = server.player.requests.at(-1)?.request.messages.map((one) => one.text) ?? [];
  const parts = new Map(
    last
      .join("\n")
      .split(/^## /m)
      .map((part) => [part.split("\n")[0], part]),
  );
  const failed = "These checks failed";
  expect(parts.get("Τι είπε ο χρήστης")).toContain("Φτιάξε το β.txt");
  expect(parts.get("Τι είπε ο χρήστης")).not.toContain(failed);
  expect(parts.get("Τι σημείωσε το πρόγραμμα, όχι ο χρήστης")).toContain(failed);
});
