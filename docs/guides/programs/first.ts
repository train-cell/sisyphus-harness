/**
 * A program of your own that gives the harness a task. It shows what happens, asks its person what the run asks, stops the run with Ctrl-C and
 * reads the receipt. From a checkout:
 *
 *     node docs/guides/programs/first.ts PROJECT "what is to be done"
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { BRAND, KernelClient } from "../../../packages/protocol/src/index.ts";

const PROGRAM = fileURLToPath(new URL("../../../packages/cli/src/bin.ts", import.meta.url));
const [project, goal] = process.argv.slice(2);
if (project === undefined || goal === undefined) throw new Error("usage: first.ts PROJECT GOAL");

interface Refusal {
  readonly code: string;
  readonly message: string;
}

// 1. The local address. It is a child of this program and ends with it. Its first line has the address and a code for signing in.
const words = ["web", "-C", project, "--port", "0", "--json", "--print-code"];
const web = spawn(process.execPath, [PROGRAM, ...words, "--stop-when-stdin-closes"], {
  stdio: ["pipe", "pipe", "ignore"],
  detached: true, // Ctrl-C is for this program, which still needs the address then.
});
const opened = await new Promise<{ url: string; code: string; error?: Refusal }>((done, fail) => {
  createInterface({ input: web.stdout }).once("line", (line) => done(JSON.parse(line)));
  web.once("exit", () => fail(new Error("the local address did not open")));
});
if (opened.error !== undefined) throw new Error(opened.error.message);
const { origin } = new URL(opened.url);

// 2. The code opens one session, once. The session is a cookie and a word that goes with every change.
const signIn = await fetch(`${origin}/api/v1/auth/session`, {
  method: "POST",
  headers: { origin, "content-type": "application/json" },
  body: JSON.stringify({ code: opened.code }),
});
const { data } = (await signIn.json()) as { data: { csrf_token: string } };
const headers = {
  origin,
  "content-type": "application/json",
  cookie: signIn.headers.get("set-cookie")?.split(";")[0] ?? "",
  "x-csrf-token": data.csrf_token,
};

/** One change. Its `command_id` makes it one change also when it is sent again after a lost answer. */
async function post(path: string, body: object): Promise<unknown> {
  const answer = await fetch(`${origin}/api/v1${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ command_id: randomUUID(), ...body }),
  });
  const said = (await answer.json()) as { data?: unknown; error?: Refusal };
  if (said.error !== undefined) throw new Error(said.error.message);
  return said.data;
}

// 3. A task. A worker of its own does it, so it goes on when this program ends.
const { run_id } = (await post("/runs", { goal, mode: "ask" })) as { run_id: string };
console.log(`run ${run_id}`);

// 4. The client of the kernel reads the record and stops the run. As "system" it can answer no question.
const appHome = process.env.APP_HOME ?? join(homedir(), BRAND.homeDir);
const kernel = await KernelClient.connect({ appHome, as: "system" });
const stopped = new Promise<null>((done) => {
  process.on("SIGINT", () => {
    done(null);
    const asked = kernel.call("run.cancel", { command_id: randomUUID(), run_id });
    asked.catch((refused: Error) => console.error(refused.message));
  });
});

/** Foreign words for a terminal, without the signs that would move it or hide something. */
const shown = (text: unknown) => String(text).replaceAll(/(?!\n)\p{C}/gu, "\uFFFD");

const typed = createInterface({ input: process.stdin });
const nobody = new Promise<string>((done) => typed.once("close", () => done("")));
for await (const { event_type, payload } of kernel.follow(run_id, 0)) {
  if (event_type === "token_delta") process.stdout.write(shown(payload.text));
  if (event_type === "tool_start") console.log(`\n… ${shown(payload.summary)}`);
  if (event_type === "approval_needed") await ask(String(payload.approval_id));
}

/** 5. A question of the run is for a person. This program shows all of it and hands on what they type. */
async function ask(id: string): Promise<void> {
  const { questions } = await kernel.call("trust.approval_list", {});
  const approval = questions.find((one) => one.approval.approval_id === id)?.approval;
  if (approval === undefined) return; // Somebody has answered it already, or its time is over.
  console.log(`\nThe run asks: ${shown(approval.summary)}`);
  console.log(shown(JSON.stringify(approval.payload)));
  console.log("yes or no?");
  const line = new Promise<string>((done) => typed.once("line", done));
  // Null: Ctrl-C has stopped the run. Where nobody is, nobody has said yes.
  const said = await Promise.race([stopped, line, nobody]);
  if (said === null) return;
  await post(`/approvals/${id}/${said.trim() === "yes" ? "approve" : "deny"}`, {
    expected_revision: approval.decision_revision,
    payload_sha256: approval.payload_sha256,
  });
}

// 6. The receipt says how it ended and what proves it. What the model says about its work is no proof.
const { receipt } = await kernel.call("run.receipt", { run_id });
console.log(`\n${receipt?.terminal_state}`);
for (const check of receipt?.checks ?? []) console.log(`  ${shown(JSON.stringify(check))}`);
kernel.close();
typed.close();
web.stdin.end();
process.exitCode = receipt?.terminal_state === "succeeded" ? 0 : 1;
