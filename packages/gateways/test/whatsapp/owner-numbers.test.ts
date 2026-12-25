/** The owner's number and the account may be written in the owner's file, which is read again at each start (plan §13, H14). */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ownerRulesOf } from "../../src/whatsapp/owner-rules.ts";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wa-numbers-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

/** Writes the owner's file with the owner's rights, as the owner sets it. */
function ownerFile(text: string): void {
  const folder = join(home, "gateways", "whatsapp");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, "owner.json");
  writeFileSync(file, text, { mode: 0o600 });
  chmodSync(file, 0o600);
}

describe("the owner's numbers in the owner's file", () => {
  it("are read when they are phone numbers, and are none when they are not written", () => {
    ownerFile(JSON.stringify({ owner: "15555550101", account: "15555550102" }));
    expect(ownerRulesOf(home)).toMatchObject({ owner: "15555550101", account: "15555550102" });
    ownerFile("{}");
    expect(ownerRulesOf(home)).toMatchObject({ owner: undefined, account: undefined });
  });

  it("refuse a number that is no phone number, by the file's name and the key", () => {
    ownerFile(JSON.stringify({ owner: "the owner" }));
    expect(() => ownerRulesOf(home)).toThrow(/ERR_OWNER_RULES[\s\S]*owner/);
    ownerFile(JSON.stringify({ account: "+30 call me" }));
    expect(() => ownerRulesOf(home)).toThrow(/ERR_OWNER_RULES[\s\S]*account/);
  });
});
