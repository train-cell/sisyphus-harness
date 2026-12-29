/** Privacy of the spans (plan §15): no word of a task reaches a span, only metrics, IDs and digests. */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { hookAt } from "../support/guards.ts";
import { bash, Workshop, writes } from "../support/workshop.ts";
import { lastSpans } from "./spans.ts";

// Marks that a person would never want in a trace: in the goal, a file name, the arguments, the answer and a tool output, and in the words
// around a refusal and a failure.
const GREEK_MARK = "ΜΑΡΚΑ-ΕΛ-4417";
const ENGLISH_MARK = "MARK-EN-9083";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

/** The rows of the trace, read from the file of the kernel with a second connection, as a person with the file would, and all that stands in
 * the other tables. The file itself cuts a long text into pages, so a mark could be cut in two there. */
function stored(): { readonly rows: string; readonly record: string } {
  const raw = new DatabaseSync(join(shop.at.home, "state", "ledger.sqlite"), { readOnly: true });
  try {
    const names = raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE '%VIRTUAL%'")
      .all()
      .map(({ name }) => String(name));
    const all = (name: string) => wordsOf(raw.prepare(`SELECT * FROM "${name}"`).all());
    const others = names.filter((name) => name !== "otel_spans");
    return { rows: all("otel_spans"), record: others.map(all).join("\n") };
  } finally {
    raw.close();
  }
}

const wordsOf = (rows: readonly Record<string, unknown>[]): string =>
  rows
    .flatMap((row) => Object.values(row))
    .map((value) => (value instanceof Uint8Array ? Buffer.from(value).toString("utf8") : value))
    .join("\n");

/** The control is the record: the marks are there, so an empty search in the rows means something. */
function holdsNo(...marks: string[]): void {
  const { rows, record } = stored();
  for (const mark of marks) {
    expect(record).toContain(mark);
    expect(rows).not.toContain(mark);
  }
}

it("no mark of a whole task is in a raw row of otel_spans", async () => {
  await shop.scene([
    writes(`${GREEK_MARK}.txt`, `κείμενο ${ENGLISH_MARK}\n`),
    bash(`echo ${ENGLISH_MARK}`, "c2"),
    says(text(`Τελείωσα το ${GREEK_MARK} με το ${ENGLISH_MARK}.`)),
  ]);
  const goal = `Γράψε το ${GREEK_MARK} και ${ENGLISH_MARK}`;
  // Nobody says yes to its file, so somebody is needed (D219). The trace is there all the same.
  expect((await shop.cli(["run", goal])).exit).toBe(3);
  holdsNo(GREEK_MARK, ENGLISH_MARK);
});

it("nor one of what was refused: a path outside, a command, a tool that does not exist, and the reason of a hook", async () => {
  const [outside, command, tool, reason] = ["OUT-5521", "ΕΝΤΟΛΗ-5522", "tool_5523", "ΛΟΓΟΣ-5524"];
  const { player } = await shop.scene([
    calls(call("c1", "read"), args({ path: `/srv/${outside}/a.txt` })),
    bash(`git push https://example.invalid/${command} main`, "c2"),
    calls(call("c3", tool), args({ path: "a.txt" })),
    writes("β.txt", "δύο\n", "c4"),
    says(text("Δεν έγινε τίποτε.")),
  ]);
  await hookAt(
    shop,
    { id: "says-no", event: "PreToolUse" },
    `({ path }) => path === "β.txt" ? { action: "deny", reason: "${reason}" } : { action: "allow" }`,
  );
  await shop.cli(["run", "Δοκίμασε"]);
  const spans = await lastSpans(shop);
  const failed = spans.filter(
    ({ name, status }) => name === "harness.tool.exec" && status !== "OK",
  );
  expect(failed.length).toBeGreaterThanOrEqual(3);
  // The control: all of these words went through the program, because its last question to the model has them.
  const asked = JSON.stringify(player.requests.at(-1)?.request);
  const { rows } = stored();
  for (const mark of [outside, command, tool, reason]) {
    expect(asked).toContain(mark);
    expect(rows).not.toContain(mark);
  }
});

it("nor one of a provider that fails and says the prompt again, or ends an answer with words of its own", async () => {
  const [failure, ending] = ["FAILURE-6631", "ΤΕΛΟΣ-6632"];
  let times = 0;
  // stands in: a provider that fails with the prompt in its message, and then ends an answer with a word that no dialect has.
  const server = createServer((asked, answer) => {
    asked.resume();
    asked.on("end", () => {
      times += 1;
      if (times === 1) {
        answer.writeHead(400, { "content-type": "application/json" });
        answer.end(JSON.stringify({ error: { message: `bad prompt: ${failure}`, code: failure } }));
        return;
      }
      const choice = { index: 0, delta: { content: "Ναι." }, finish_reason: `${ending} α.txt` };
      answer.writeHead(200, { "content-type": "text/event-stream" });
      answer.end(`data: ${JSON.stringify({ choices: [choice] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await shop.scene([says(text("Ναι."))]);
  shop.models({
    default: "own/m",
    providers: [
      {
        ...{ id: "own", dialect: "openai", base_url: `http://127.0.0.1:${port}/v1` },
        models: [{ id: "m", context_window: 128_000 }],
      },
    ],
  });
  try {
    await shop.cli(["run", "Πες ναι"]);
    await shop.cli(["run", "Πες ναι"]);
  } finally {
    await new Promise((done) => server.close(done));
  }
  expect(times).toBeGreaterThanOrEqual(2);
  const ends = (await lastSpans(shop)).filter(({ name }) => name === "harness.llm.call");
  expect(ends.at(-1)?.attributes.finish_reason).toBe("other");
  const { rows } = stored();
  for (const mark of [failure, ending]) expect(rows).not.toContain(mark);
});
