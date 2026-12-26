/**
 * A grown tool in one run with a job in the background, a rewind and a fork (plan §7.6, §12, H13): nothing of the tool stays in the project,
 * the rewind brings back what the run itself has written and says what it cannot know, and the fork finds the tool again.
 * stands in: the word of the gate (`Changes`) and the replay server for a real model. Everything else is the program's own.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { Changes, folderTexts, TOOL_PACK } from "../support/changes.ts";
import { runWithYes } from "../support/lessons.ts";
import { Workshop, writes } from "../support/workshop.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/echo-pack", import.meta.url));
const PACK = "echo-pack";
const TOOL = "organ__echo-pack__echo";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  const changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  for (const flag of ["tools.deferral", "tools.grown"])
    expect((await shop.cli(["flags", "set", flag, "on"])).exit).toBe(0);
  const texts = folderTexts(FIXTURE);
  // One that says that it changes something: the runtime looks at the project before and after each of its calls.
  const listed = (texts["tools.json"] ?? "").replace('"reads_only": true', '"reads_only": false');
  expect(listed).toContain('"reads_only": false');
  await changes.tried("echo-pack-1", PACK, { ...texts, "tools.json": listed }, TOOL_PACK);
}, 600_000);
afterEach(closeReplays);
afterAll(() => shop.close());

const search = (id: string, input: unknown) => calls(call(id, "tool_search"), args(input));
const echo = (words: string, id: string) => [
  search(`${id}-1`, { load: [TOOL] }),
  search(`${id}-2`, { call: TOOL, arguments: { text: words } }),
];

/** What the model has read of its tools, in its last request. */
const readBy = (model: {
  readonly player: {
    readonly requests: readonly {
      readonly request: { readonly messages: readonly { role: string; text: string }[] };
    }[];
  };
}): string[] =>
  (model.player.requests.at(-1)?.request.messages ?? [])
    .filter(({ role }) => role === "tool")
    .map(({ text }) => text);

it("a grown tool that says it changes something answers, and its refusal is the refusal of the program", async () => {
  const model = await shop.modelSays([
    ...echo("Γεια σου", "a"),
    search("r-1", { call: TOOL, arguments: { text: "δύο\nγραμμές" } }),
    says(text("Τέλος.")),
  ]);
  const done = await shop.cli(["run", "Ρώτα το εργαλείο", "-m", "ask", "--json"]);
  expect(done.exit, done.out + done.err).toBe(0);
  const [, answer, refusal] = readBy(model);
  expect(answer).toBe('{"echo":"Γεια σου"}');
  expect(refusal).toMatch(/^ERR_TEXT: organ__echo-pack__echo answers: /);
  expect(refusal).not.toContain("no certain outcome");
}, 300_000);

it("beside a job, a rewind brings back the files of the run and names the job, and a fork calls the tool again", async () => {
  const command = "sleep 2; printf JOB > job.txt";
  const first = await shop.modelSays([
    writes("β.txt", "δύο\n", "w-1"),
    calls(call("j-1", "bash"), args({ command, background: true })),
    // It works for eight seconds, and the job writes in that time.
    ...echo("wait", "s"),
    says(text("Τέλος.")),
  ]);
  const done = await runWithYes(shop, ["run", "Όλα μαζί", "-m", "accept-edits", "--json"]);
  expect(done.exit, done.out + done.err).toBe(0);
  expect(readBy(first).at(-1)).toBe('{"echo":"wait"}');
  expect(existsSync(shop.inProject("job.txt"))).toBe(true);
  const { run_id } = done.json() as { run_id: string };
  const back = await shop.cli(["rewind", run_id, "--yes"]);
  expect(back.exit, back.out + back.err).toBe(0);
  expect(existsSync(shop.inProject("β.txt"))).toBe(false);
  expect(back.screen).toContain("it began a job in the background");
  const fork = await shop.cli(["fork", run_id, "--json"]);
  expect(fork.exit, fork.out + fork.err).toBe(0);
  const { session_id } = fork.json() as { session_id: string };
  const second = await shop.modelSays([...echo("Γεια", "f"), says(text("Τέλος."))]);
  const again = await shop.cli(["run", "Ξανά", "--session", session_id, "--json"]);
  expect(again.exit, again.out + again.err).toBe(0);
  expect(readBy(second).at(-1)).toBe('{"echo":"Γεια"}');
}, 300_000);
