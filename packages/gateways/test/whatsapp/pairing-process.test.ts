/**
 * The pairing runs in a process of its own, with a cleaned environment (plan H14 P4, R26). The starter is ours and real; the library that it
 * starts is a stand-in (test/support/pairing-library.ts), which reports what it can see. The live pairing is the owner's own action and is
 * not run here.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PAIRING_ENV_KEYS, runPairing } from "../../src/whatsapp/pairing.ts";

const LIBRARY = fileURLToPath(new URL("../support/pairing-library.ts", import.meta.url));

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "pairing-"));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe("the pairing process", () => {
  it("runs in a process of its own, with only its own variables, and with the arguments it was given", async () => {
    const report = join(folder, "report.json");
    const parent = {
      ...process.env,
      OPENAI_API_KEY: "sk-test-not-real",
      WHATSAPP_TOKEN: "token-not-real",
      HARNESS_TEST_SECRET: "secret-not-real",
    };
    const run = await runPairing({
      command: [process.execPath, LIBRARY],
      args: ["pair", "--device", "WhatsApp account of the owner", report],
      parent,
      added: { APP_HOME: folder },
    });
    expect(run).toMatchObject({ code: 0, signal: null, stderr: "" });
    const seen = JSON.parse(readFileSync(report, "utf8")) as {
      pid: number;
      args: string[];
      env: string[];
    };
    // A process of its own: the library is not the starter.
    expect(seen.pid).not.toBe(process.pid);
    expect(seen.args).toEqual(["pair", "--device", "WhatsApp account of the owner"]);
    // Only the variables of the cleaned environment reach it, and none of the keys that the starter has. macOS adds one variable of its own
    // to every process, which the starter does not pass; it holds no secret.
    const SYSTEM_ADDED = "__CF_USER_TEXT_ENCODING";
    const allowed = [...(PAIRING_ENV_KEYS as readonly string[]), SYSTEM_ADDED];
    expect(seen.env.filter((key) => !allowed.includes(key))).toEqual([]);
    expect(seen.env).toContain("APP_HOME");
    for (const secret of ["OPENAI_API_KEY", "WHATSAPP_TOKEN", "HARNESS_TEST_SECRET"])
      expect(seen.env).not.toContain(secret);
  });
});
