/**
 * What `doctor` did not see (plan §7.7, H12): an app folder that cannot be made, an older kernel that still works for the home, and a file of the
 * language servers that does not count. The kernel, the files and their rights are real. The model is played.
 */
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { KernelError } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { folderWith, removeFolders } from "../../importers/test/support/folder.ts";
import { kernelBinary } from "../../protocol/test/client/support/real-kernel.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { messageOf } from "../src/cause.ts";
import { cli } from "./support/terminal.ts";
import { Workshop } from "./support/workshop.ts";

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
const inOne = (all: string) => all.replace(/\s+/g, " ");
afterEach(async () => {
  removeFolders();
  await closeReplays();
});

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

describe("over a home that is in use", () => {
  let shop: Workshop;
  beforeAll(async () => {
    shop = await Workshop.open();
  });
  afterAll(() => shop.close());
  const doctor = () => shop.cli(["doctor", "--no-servers", "--json"]);

  it("a kernel that began before the program was built is told, and what ends it", async () => {
    await shop.scene([says(text("Ναι."))]);
    expect(checkOf(await doctor(), "kernel")?.key).toBe("kernel.answers");
    const socket = join(shop.at.home, "run", "kernel.sock");
    const { atime, mtime } = statSync(socket);
    utimesSync(socket, atime, new Date(statSync(kernelBinary()).mtimeMs - 60_000));
    const found = checkOf(await doctor(), "kernel");
    utimesSync(socket, atime, mtime);
    expect(found).toMatchObject({ key: "kernel.older", state: "limited" });
    expect(found?.next).toContain("ends by itself 30 minutes after");
  });

  it("an answer that this program does not know says so in every command", () => {
    const error = (code: string) =>
      new KernelError({ code, message: "the answer is another one", outcome: "answered" });
    expect(messageOf(error("ERR_ANSWER_INVALID"))).toMatch(
      /^the answer is another one\. An older kernel may still work for this home/u,
    );
    expect(messageOf(error("ERR_NOT_FOUND"))).toBe("the answer is another one");
  });

  it("a file of the language servers that does not count is told by doctor and once by a run", async () => {
    await shop.scene([says(text("Ναι.")), says(text("Ναι."))]);
    const file = join(shop.at.home, "config", "code.json");
    const right = { trusted: ["/x"], servers: [{ language: "python", argv: ["pylsp"] }] };
    expect(checkOf(await doctor(), "code")).toBeUndefined();
    for (const [content, why] of [
      ['{"trusted": [', "it is no JSON"],
      ["{}", '"trusted" is a list of folders'],
      [JSON.stringify({ ...right, server: [] }), 'a word that nobody knows: "server"'],
      [
        JSON.stringify({ ...right, servers: [{ language: "python", argv: "pylsp" }] }),
        '"argv" of server 1 is a list of the words of its command',
      ],
      [Buffer.from('{"trusted": ["/\xe1"]}', "latin1"), "it is not written in UTF-8"],
      [`{"trusted": []${" ".repeat(70_000)}}`, "it is too long"],
    ] as const) {
      writeFileSync(file, content, { mode: 0o600 });
      const found = checkOf(await doctor(), "code");
      expect(found, why).toMatchObject({ key: "code.wrong", state: "limited" });
      expect(found?.says).toContain(why);
    }
    const said = await shop.cli(["run", "Πες ναι"]);
    expect(said.exit, said.err).toBe(0);
    expect(inOne(said.err).match(/config\/code\.json does not count/gu)).toHaveLength(1);
    // The kernel takes a time of null for none.
    const timed = { ...right, servers: [{ ...right.servers[0], idle_seconds: null }] };
    writeFileSync(file, JSON.stringify(timed), { mode: 0o600 });
    expect(checkOf(await doctor(), "code")).toBeUndefined();
    const quiet = await shop.cli(["run", "Πες ναι"]);
    expect(quiet.err).not.toContain("code.json");
    rmSync(file);
  });

  it("the folder of that file counts too, as for the kernel", async () => {
    const { home } = shop.at;
    const config = join(home, "config");
    const wrong = async (why: string) => {
      const found = checkOf(await doctor(), "code");
      expect(found, why).toMatchObject({ key: "code.folder", state: "limited" });
      expect(found?.says).toContain(why);
    };
    // Without the file nobody has named a server, whatever its folder is.
    chmodSync(config, 0o770);
    expect(checkOf(await doctor(), "code")).toBeUndefined();
    writeFileSync(join(config, "code.json"), '{"trusted": []}', { mode: 0o600 });
    await wrong("others can change its folder config");
    chmodSync(config, 0o700);
    const mode = statSync(home).mode & 0o777;
    chmodSync(home, mode | 0o020);
    await wrong("others can change the app folder");
    chmodSync(home, mode);
    expect(checkOf(await doctor(), "code")).toBeUndefined();
    renameSync(config, `${home}-dotfiles`);
    symlinkSync(`${home}-dotfiles`, config);
    await wrong("its folder config is a link");
    rmSync(config);
    renameSync(`${home}-dotfiles`, config);
    rmSync(join(config, "code.json"));
  });
});
