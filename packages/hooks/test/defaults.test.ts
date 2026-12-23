/** The two hooks of the product, as programs: the same Node, the same rights and the same input as in the sandbox. */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { decode } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import type { HookInput } from "../src/rights.ts";
import { inputOf } from "./support/world.ts";

const scriptOf = (name: string) =>
  readFileSync(new URL(`../../../defaults/hooks/${name}/guard.mjs`, import.meta.url), "utf8");

function answerOf(name: string, input: unknown) {
  return runScript(scriptOf(name), input).answer;
}

function runScript(script: string, input: unknown) {
  const words = ["--permission", "--input-type=module", "-e", script, "--"];
  const done = spawnSync(process.execPath, words, {
    input: typeof input === "string" ? input : JSON.stringify(input),
    encoding: "utf8",
    env: {},
    cwd: fileURLToPath(new URL("../../../", import.meta.url)),
  });
  if (done.status !== 0) return { answer: { action: "crash", reason: "" }, errors: done.stderr };
  return { answer: decode("HookDecision", JSON.parse(done.stdout)), errors: done.stderr };
}

const command = (text: string, extra: Partial<HookInput> = {}) =>
  inputOf({ tool_name: "bash", tool_class: "shell", arguments: { command: text }, ...extra });

describe("protected-path", () => {
  const ask = (input: HookInput) => answerOf("protected-path", input);
  const DENIED: [string, HookInput][] = [
    ["a file with variables", inputOf({ arguments: { path: ".env" } })],
    ["one below a Greek folder", inputOf({ arguments: { path: "ρυθμίσεις/production.env" } })],
    ["capitals", inputOf({ arguments: { file_path: "Deploy/.ENV.local" } })],
    ["a key", inputOf({ arguments: { paths: ["src/a.ts", "κλειδιά/server.pem"] } })],
    ["a folder with keys", inputOf({ arguments: { folder: "../../.ssh/" } })],
    ["the data of git, to write", inputOf({ arguments: { path: ".git/config" } })],
    ["a command", command("cat src/a.ts 'deploy/.env'")],
    ["a redirection without a space", command("echo x>.netrc")],
    ["an option with a value", command("tar --file=x.tar --directory=a/.aws")],
    ["a list of words", inputOf({ arguments: { argv: ["cp", "id_ed25519", "x"] } })],
    ["something deep inside", inputOf({ arguments: { edits: [{ target: { path: "a/.env" } }] } })],
  ];
  it.each(DENIED)("refuses %s", (_name, input) => {
    const { action, reason } = ask(input);
    expect(action).toBe("deny");
    expect(reason).toContain("is protected");
  });

  const ALLOWED: [string, HookInput][] = [
    ["an ordinary file", inputOf()],
    ["a sample", inputOf({ arguments: { path: ".env.example" } })],
    ["a text about keys", inputOf({ arguments: { path: "docs/ssh.md", text: "βάλε το .env" } })],
    ["the data of git, to read", command("git log && ls .git")],
    ["the variables of a program", command("node -e 'console.log(process.env)'")],
    ["no arguments", inputOf({ arguments: {} })],
  ];
  it.each(ALLOWED)("lets %s pass", (_name, input) => {
    expect(ask(input).action).toBe("allow");
  });

  it("gives no answer to an input that it cannot read, and that refuses", () => {
    expect(answerOf("protected-path", "{").action).toBe("crash");
    expect(answerOf("protected-path", "").action).toBe("crash");
  });
});

describe("secret-in-command", () => {
  const ask = (text: string) => answerOf("secret-in-command", command(text));
  // Made here, so that no text of this kind stands in the repository.
  const letters = (count: number) => "aB3dE6gH9k".repeat(20).slice(0, count);
  const DENIED: [string, () => string, string][] = [
    ["a key", () => `curl -H 'x-api-key: sk-ant-${letters(40)}' x`, "an API key"],
    ["a key of a cloud", () => `aws configure set id AKIA${"A1".repeat(8)}`, "an API key"],
    ["a token", () => `git clone https://ghp_${letters(36)}@example.com/x`, "an access token"],
    ["a header", () => `curl -H "Authorization: Bearer ${letters(30)}" x`, "a token in a header"],
    ["an address", () => `psql postgres://άννα:${letters(12)}@example.com/x`, "a password in"],
    [
      "a private key",
      () => `echo '-----BEGIN ${"RSA PRIVATE"} KEY-----\n${letters(64)}' > k`,
      "a private key",
    ],
  ];
  it.each(DENIED)("refuses %s, and does not repeat it", (_name, text, kind) => {
    const { action, reason } = ask(text());
    expect(action).toBe("deny");
    expect(reason).toContain(kind);
    expect(reason).not.toContain(letters(12));
  });

  it("wants a person to look at a password that is written out", () => {
    for (const text of [
      `mysql --password=${letters(12)}`,
      `export API_KEY="${letters(16)}"`,
      `echo 'κωδικός: ${letters(10)}'`,
    ]) {
      expect([text, ask(text).action]).toEqual([text, "ask"]);
    }
    const token = answerOf("secret-in-command", inputOf({ arguments: { token: letters(20) } }));
    expect(token.action).toBe("ask");
  });

  it("lets variables, ordinary words and Greek pass", () => {
    for (const text of [
      'mysql --password="$DB_PASSWORD"',
      `echo token=\${TOKEN}`,
      "grep -rn 'password' src",
      "echo 'Ο κωδικός άλλαξε χθες'",
      "git commit -m 'fix: ask-user-again-when-the-token-ends'",
      "curl https://example.com:8443/path@v2",
    ]) {
      expect([text, ask(text).action]).toEqual([text, "allow"]);
    }
  });

  /** The time of the processor, because the clock on the wall also counts what other programs do. */
  it("answers in time for the longest input that a hook can get", () => {
    const measured = `${scriptOf("secret-in-command")}
const { user, system } = process.cpuUsage();
process.stderr.write(String((user + system) / 1_000));`;
    for (const piece of ["a.", "eyJ-", "x://", "token ", "κωδικός", "sk-a "]) {
      const text = piece.repeat(Math.floor(60_000 / Buffer.byteLength(piece)));
      const { answer, errors } = runScript(measured, command(text));
      expect(answer.action).toBe("allow");
      expect(errors).toMatch(/^[\d.]+$/);
      expect(Number(errors)).toBeLessThan(1_500);
    }
  });
});
