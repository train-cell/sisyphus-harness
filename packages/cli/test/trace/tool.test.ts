/** What a tool call says about itself in the trace (plan §15): the wall, the end of the program, and the whole output beside the part that the model got. */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { atTerminal } from "../support/stand-ins.ts";
import { bash, Workshop, writes } from "../support/workshop.ts";
import { lastSpans } from "./spans.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const DONE = says(text("Έτοιμο."));
const toolSpans = async () =>
  (await lastSpans(shop)).filter(({ name }) => name === "harness.tool.exec");

it("a command says that it ran behind the wall and how it ended, and a tool that is no command says neither", async () => {
  await shop.scene([
    bash("printf 'ένα\\n'; exit 3", "c1"),
    bash("true", "c2"),
    writes("β.txt", "δύο\n", "c3"),
    calls(call("c4", "bash"), args({ command: "sleep 30", seconds: 1 })),
    DONE,
  ]);
  expect((await shop.cli(["run", "Τρέξε τις εντολές"], atTerminal())).exit).toBe(0);

  const [failed, worked, wrote, late] = await toolSpans();
  expect(failed).toMatchObject({
    status: "ERROR",
    attributes: {
      ...{ sandboxed: true, exit_code: 3, failure_code: "ERR_EXIT_CODE" },
      // The seven bytes of the word itself, without the lines that the harness puts around it.
      output_bytes: 7,
    },
  });
  expect(worked).toMatchObject({
    status: "OK",
    attributes: { sandboxed: true, exit_code: 0, output_bytes: 0, evidence_handle: null },
  });
  expect(wrote?.attributes).toMatchObject({ sandboxed: null, exit_code: null });
  // It was stopped, so it never gave a code of its own.
  expect(late?.attributes).toMatchObject({
    ...{ sandboxed: true, exit_code: null, failure_code: "ERR_TOOL_TIMEOUT" },
  });
});

it("a long output has its whole size, the size of the part that the model got, and the handle of all of it", async () => {
  await shop.scene([
    bash("yes 'μία γραμμή' | head -c 200000", "c1"),
    calls(call("c2", "read"), args({ path: "docs/long.md" })),
    DONE,
  ]);
  mkdirSync(shop.inProject("docs"), { recursive: true });
  const long = `${Array.from({ length: 400 }, (_, at) => `γραμμή ${at}`).join("\n")}\n`;
  writeFileSync(shop.inProject("docs/long.md"), long);
  expect((await shop.cli(["run", "Διάβασε πολλά"], atTerminal())).exit).toBe(0);

  const [command, read] = await toolSpans();
  expect(command?.attributes.output_bytes).toBe(200_000);
  expect(command?.attributes.compressed_bytes).toBeLessThan(60_000);
  const whole = Buffer.from("μία γραμμή\n".repeat(20_000)).subarray(0, 200_000);
  const digest = createHash("sha256").update(whole).digest("hex");
  expect(command?.attributes.evidence_handle).toBe(`evidence://${digest}`);
  expect(read?.attributes).toMatchObject({ evidence_handle: null });
  expect(read?.attributes.output_bytes).toBe(read?.attributes.compressed_bytes);
});
