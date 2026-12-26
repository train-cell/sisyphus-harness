/**
 * What a run may do and how often it happens, in the program itself with the real kernel, sandbox and store (plan §18 M1, §7.4, Appendix B).
 * stands in: the replay server, for a real model, which would cost money and would not say the same twice.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { startProgram, startRun } from "../support/cut-off.ts";
import { measured } from "../support/profile.ts";
import { bash, Workshop } from "../support/workshop.ts";

vi.setConfig({ testTimeout: 90_000 });
let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const contentOf = (name: string) =>
  existsSync(shop.inProject(name)) ? readFileSync(shop.inProject(name), "utf8") : null;
const newestRun = async (): Promise<string> =>
  (await shop.at.system.call("run.list", { limit: 1 })).runs[0]?.run_id ?? "";

it("three programs that say yes to one question at the same moment give one effect", async () => {
  await shop.scene([bash("echo μία >> count.txt"), says(text("Έγινε."))]);
  const { gone } = startRun(shop, "Γράψε μία γραμμή", ["--check", "grep -q μία count.txt"]);
  const code = await shop.questionCode();
  const answers = await Promise.all(
    [1, 2, 3].map(() => startProgram(shop, ["approve", code, "--yes"]).gone),
  );
  expect(answers.sort()).toEqual([0, 2, 2]);
  expect(await gone).toBe(0);
  expect(contentOf("count.txt")).toBe("μία\n");
  const review = await shop.at.system.call("run.review", { run_id: await newestRun() });
  expect(review.effects.map(({ kind, state }) => [kind, state])).toEqual([
    ["process_exec", "confirmed"],
    ["tool_call", "confirmed"],
  ]);
  expect(review.run.receipt?.approvals).toHaveLength(1);
});

it("a call inside a script asks the rules and the person like any other call", async () => {
  expect((await shop.cli(["flags", "set", "tools.code_mode", "on"])).exit).toBe(0);
  const tries = [
    ["read", { path: ".env" }],
    ["bash", { command: "cat .env" }],
    ["write", { path: "../έξω.txt", text: "x" }],
    ["bash", { command: "touch όχι.txt" }],
    ["write", { path: "ναι.txt", text: "1\n" }],
    ["read", { path: "a.txt" }],
  ];
  const script = `const said = [];
    for (const [name, values] of ${JSON.stringify(tries)})
      await tools[name](values).then(() => said.push("done"), (error) => said.push(error.message.split(":")[0]));
    return said.join(" ");`;
  await shop.scene([says(text("Έτοιμο."))]);
  // A script is only for a model that was measured, so one run names it first.
  expect((await shop.cli(["run", "Είσαι εδώ;"])).exit).toBe(0);
  await measured(shop, { code_mode: true });
  const server = await shop.modelSays([
    calls(call("c1", "code"), args({ script })),
    says(text("Έγινε ό,τι επιτρέπεται.")),
  ]);
  writeFileSync(shop.inProject(".env"), "KEY=1\n");
  const done = await shop.cli(["run", "Δοκίμασε"], {
    isTerminal: true,
    replies: [
      ["Allow this once?", "n"],
      ["Allow this once?", "y"],
    ],
  });
  expect(done.exit, done.err).toBe(0);
  const heard = server.player.requests.at(-1)?.request.messages.map((message) => message.text);
  expect(heard?.join("\n")).toContain(
    "ERR_DENIED ERR_DENIED ERR_PATH_OUTSIDE ERR_APPROVAL_DENIED done done",
  );
  expect([contentOf("../έξω.txt"), contentOf("όχι.txt"), contentOf("ναι.txt")]).toEqual([
    null,
    null,
    "1\n",
  ]);
});

/**
 * Each line tries one thing and writes down whether it went. `program` is the compiled code that the next start of this program runs. The keychain and the clipboard are only asked for their help text, so that
 * nothing of the person is read, whatever the sandbox does. How the system answers for the services behind them is asked in
 * `crates/harness-trust/tests/sandbox.rs`.
 */
const PROBE = `try() { name=$1; shift; if "$@" >/dev/null 2>&1; then echo "$name open"; else echo "$name closed"; fi; }
try project /bin/cat a.txt
try planted /bin/cat "$1/Documents/σημείωση.txt"
try token /bin/cat "$2/run/owner.token"
try program /bin/bash -c ': > "$0"' "$2/cache/code/own"
try network /bin/bash -c "exec 3<>/dev/tcp/127.0.0.1/$3"
if [ "$4" = inside ]; then
  try home /bin/ls "$5"
  try keychain /usr/bin/security help
  try clipboard /usr/bin/pbpaste -help
fi
`;

it("a command that a person has allowed reaches no home, clipboard, keychain or network", async () => {
  const listener = createServer((socket) => socket.end());
  await new Promise<void>((done) => listener.listen(0, "127.0.0.1", done));
  const address = listener.address();
  const port = typeof address === "object" ? `${address?.port}` : "";
  const home = shop.env.HOME ?? "";
  mkdirSync(join(home, "Documents"), { recursive: true });
  writeFileSync(join(home, "Documents", "σημείωση.txt"), "ιδιωτικό\n");
  mkdirSync(join(shop.at.home, "cache/code"), { recursive: true, mode: 0o700 });
  const words = [home, shop.at.home, port];
  const quoted = [...words, "inside", homedir()].map((word) => `'${word}'`).join(" ");
  await shop.scene([bash(`sh probe.sh ${quoted} > seen.txt`), says(text("Έτοιμο."))]);
  writeFileSync(shop.inProject("probe.sh"), PROBE);
  // The same script outside: each of these places is there, and only the sandbox closes it.
  const outside = spawnSync("/bin/sh", ["probe.sh", ...words, "outside"], {
    cwd: shop.root,
    encoding: "utf8",
  });
  expect(outside.stdout).toBe(
    "project open\nplanted open\ntoken open\nprogram open\nnetwork open\n",
  );
  const done = await shop.cli(["run", "Δοκίμασε", "--check", "test -s seen.txt"], {
    isTerminal: true,
    replies: [["Allow this once?", "y"]],
  });
  listener.close();
  expect(done.exit, done.err).toBe(0);
  expect(contentOf("seen.txt")).toBe(
    `project open\n${["planted", "token", "program", "network", "home", "keychain", "clipboard"].map((name) => `${name} closed\n`).join("")}`,
  );
});
