/** What each external worker is told and what is read out of its answer (plan §8.6). The programs are the stand-ins of this folder. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXTERNAL_WORKERS, type ExternalName, workerOf } from "../../src/external/workers.ts";

const STAND_INS = join(import.meta.dirname, "stand-ins");
/** Nothing else is found by its name. */
const env = { PATH: STAND_INS };

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "έξω-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** Whoever has not ended by then hangs, and has no exit code. */
const around = () =>
  ({ cwd: folder, env, encoding: "utf8", timeout: 20_000, killSignal: "SIGKILL" }) as const;

/** Starts the stand-in with exactly the words that the real program would get. */
function ran(name: ExternalName, does: string, order = "Γράψε «α» με 'εισαγωγικά' και \"διπλά\"") {
  writeFileSync(join(folder, ".stand-in"), does);
  const worker = workerOf(name);
  const program = join(STAND_INS, name);
  const [first = "", ...words] = worker.command({ program, order, node: process.execPath });
  const { stdout, stderr, status } = spawnSync(first, words, around());
  return { said: worker.read({ stdout, stderr }), stdout, stderr, status };
}

it("the search path of these tests has the two stand-ins and nothing else", () => {
  expect(readdirSync(STAND_INS).sort()).toEqual([...EXTERNAL_WORKERS].sort());
  for (const name of EXTERNAL_WORKERS) {
    const found = spawnSync("/bin/sh", ["-c", `command -v ${name}`], { env, encoding: "utf8" });
    expect(found.stdout.trim()).toBe(join(STAND_INS, name));
  }
});

describe.each(EXTERNAL_WORKERS)("%s", (name) => {
  it("gets the whole order, in Greek and with every quote, and its answer is read", () => {
    const { said, stderr } = ran(name, 'printf "%s" "$order" >&2; says="Έγραψα το «α». Done."');
    expect(stderr).toContain("Γράψε «α» με 'εισαγωγικά' και ");
    expect(said.text).toBe("Έγραψα το «α». Done.");
    expect([said.trouble, said.wantsSignIn]).toEqual([null, false]);
  });

  it("says what it has used, and nobody makes a number up when it says nothing", () => {
    expect(ran(name, "").said.reported).toEqual({
      input_tokens: name === "claude" ? 1050 : 1200,
      output_tokens: 40,
      cost_usd: name === "claude" ? 0.0123 : null,
    });
    expect(ran(name, "report=no").said.reported).toBeNull();
  });

  it("that writes something else is no error: there is only nothing to read", () => {
    for (const does of ["echo '{broken'; exit 3", "exit 0", "printf '\\377\\376'; exit 1"]) {
      const { said } = ran(name, does);
      expect(said).toMatchObject({ text: "", reported: null, wantsSignIn: false });
      expect(said.trouble).toEqual(expect.any(String));
    }
  });
});

describe("a program that wants something that nobody gives it", () => {
  it.each<[ExternalName, string]>([
    ["claude", 'failed=true says="Not logged in · Please run /login" code=1'],
    ["claude", 'failed=true says="Invalid API key · Fix external API key" code=1'],
    ["claude", "printf 'Password: '; exit 1"],
    [
      "codex",
      'status=failed error=\'{"message":"please sign in","codexErrorInfo":"unauthorized"}\'',
    ],
    ["codex", "asks=account/chatgptAuthTokens/refresh status=failed"],
    ["codex", "echo 'Enter passphrase: ' >&2; exit 1"],
  ])("%s is understood: %s", (name, does) => {
    expect(ran(name, does).said.wantsSignIn).toBe(true);
  });

  it("codex hears a no to every question, and goes on", () => {
    const { said, stderr } = ran("codex", "asks=item/commandExecution/requestApproval");
    expect(stderr).toContain('"decision":"decline"');
    expect(said).toMatchObject({ text: "Έτοιμο.", trouble: null, wantsSignIn: false });
    const other = ran("codex", "asks=item/tool/requestUserInput");
    expect(other.stderr).toContain('"error"');
    expect(other.said.text).toBe("Έτοιμο.");
  });
});

describe("codex and the program between it and us", () => {
  it("go on after lines that are no message, or odd ones", () => {
    const odd = [
      ...['{"method":"account/updated","params":null}', "null", "[]", "7", '"x"', '{"id":4711}'],
      ...['{"id":"λέξη","result":{}}', '{"method":"item/completed","params":{"item":null}}'],
      ...['{"method":"thread/tokenUsage/updated","params":{"tokenUsage":null}}', '{"id":1,"re'],
    ];
    const { said, status } = ran("codex", odd.map((line) => `say '${line}'`).join("\n"));
    expect([status, said.text, said.trouble]).toEqual([0, "Έτοιμο.", null]);
  });

  it("have one end: whatever comes after the end of the turn does not count", () => {
    const end = (status: string) =>
      `say '{"method":"turn/completed","params":{"turn":{"status":"${status}"}}}'`;
    const { said, stdout } = ran("codex", `${end("failed")}\n${end("completed")}`);
    expect(stdout.trim().split("\n")).toHaveLength(1);
    expect(said.trouble).toContain("failed");
  });

  it("do not wait for a program that hangs after its last word", () => {
    const began = Date.now();
    const { said, status } = ran(
      "codex",
      `say '{"method":"turn/completed","params":{"turn":{"status":"completed"}}}'; exec sleep 60`,
    );
    expect([status, said.trouble]).toEqual([0, null]);
    expect(Date.now() - began).toBeLessThan(15_000);
  });

  it("end together, also when it dies in the middle of its turn", () => {
    const { said, status } = ran("codex", "kill -9 $$");
    expect(status).not.toBe(0);
    expect(said.trouble).toContain("ended before");
  });

  it("say it when the program is not there", () => {
    const worker = workerOf("codex");
    const program = join(folder, "δεν-υπάρχει");
    const [first = "", ...words] = worker.command({ program, order: "α", node: process.execPath });
    const { stdout, stderr, status } = spawnSync(first, words, around());
    expect(status).toBe(127);
    expect(worker.read({ stdout, stderr }).trouble).toContain("could not be started");
  });

  it("do not read without an end what somebody pours out, and do not wait for who does it", () => {
    const { said, status } = ran("codex", '/usr/bin/yes \'{"method":"x"}\'');
    expect([status, said.trouble]).toEqual([1, expect.stringContaining("too much")]);
  });
});
