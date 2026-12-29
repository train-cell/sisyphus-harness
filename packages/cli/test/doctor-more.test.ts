/**
 * What `doctor` did not see (plan §7.7, H12): an app folder that cannot be made. The files and their rights are real.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { folderWith, removeFolders } from "../../importers/test/support/folder.ts";
import { kernelBinary } from "../../protocol/test/client/support/real-kernel.ts";
import { cli } from "./support/terminal.ts";

const { PATH = "" } = process.env;
interface Check {
  readonly id: string;
  readonly key: string;
  readonly state: string;
  readonly says: string;
  readonly next?: string;
}
const checkOf = (said: { json: () => unknown }, id: string): Check | undefined =>
  (said.json() as { checks: Check[] }).checks.find((one) => one.id === id);
afterEach(removeFolders);

describe("an app folder that is not there yet", () => {
  const around = (home: string, appHome: string) => ({
    env: { PATH, HOME: home, APP_HOME: appHome, HARNESS_KERNEL_BIN: kernelBinary() },
    columns: 400,
  });

  it("and that cannot be made is no Ready: the folder above it is named, and the command that opens it does it", async () => {
    const home = join(folderWith({}), "giannis.p");
    const closed = join(home, "δικά μου");
    mkdirSync(closed, { recursive: true });
    chmodSync(closed, 0o500);
    const at = around(home, join(closed, "a/b"));
    const said = await cli(["doctor", "--no-servers"], at);
    expect(said.exit, said.out).toBe(6);
    expect(said.out).toContain(`this program may not make it: ${closed} is closed`);
    const report = await cli(["doctor", "--no-servers", "--json"], at);
    expect(checkOf(report, "home")).toMatchObject({ key: "home.above_closed", state: "missing" });
    expect(JSON.stringify(report.json())).not.toContain("giannis");
    // As a person would do it: the line goes into a shell as it stands.
    const command = said.out.split("\n").find((line) => line.includes("chmod"));
    execFileSync("/bin/sh", ["-c", command?.replace(/^ *→ /, "") ?? "false"]);
    expect(statSync(closed).mode & 0o700).toBe(0o700);
    const open = await cli(["doctor", "--no-servers", "--json"], at);
    expect(checkOf(open, "home")?.key).toBe("home.first_run");
    expect(existsSync(join(closed, "a"))).toBe(false);
  });

  it("below a folder of somebody else is to lie elsewhere, and no chmod is named", async () => {
    const home = folderWith({});
    const report = await cli(
      ["doctor", "--no-servers", "--json"],
      around(home, "/etc/no-folder-of-anybody/here"),
    );
    const found = checkOf(report, "home");
    expect(found).toMatchObject({ key: "home.no_place", state: "missing" });
    expect(found?.next).toContain("APP_HOME");
    expect(found?.next).not.toContain("chmod");
  });
});
