/**
 * `app`: opens the desktop app from the terminal. No test opens a window: the program that would open it is a script of the test, which writes
 * down the words and the variables that it gets, and the app is a folder that looks like the one that `apps/desktop/build.sh` makes.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { says, text } from "../../runtime/test/support/replay.ts";
import { opened } from "../src/commands/app.ts";
import type { Said } from "./support/terminal.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
let session = "";
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
  expect((await shop.cli(["run", "ένα"])).exit).toBe(0);
  const { sessions } = await shop.at.system.call("ledger.session_list", {});
  session = sessions[0]?.session_id ?? "";
});
afterAll(() => shop.close());

const inShop = (name: string) => join(shop.at.home, "..", name);
function executable(path: string, words: string): string {
  writeFileSync(path, words);
  chmodSync(path, 0o755);
  return path;
}

/** A folder like the built app. `bundleId` is another one for a program of somebody else with this name. */
function appAt(name: string, bundleId: string = BRAND.bundleId): string {
  const app = inShop(`${name}.app`);
  mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
  executable(join(app, "Contents/MacOS/desktop"), "#!/bin/sh\n");
  const plist = `<plist><dict><key>CFBundleIdentifier</key><string>${bundleId}</string></dict></plist>`;
  writeFileSync(join(app, "Contents/Info.plist"), plist);
  return app;
}

let log = "";
let env: Record<string, string>;
beforeEach(() => {
  log = inShop(`opened-${Math.random()}`);
  const lines = `for word in "$@"; do printf '%s\\n' "$word"; done > '${log}'\nprintf '%s' "\${SECRET_WORD:-none}" > '${log}.word'\n`;
  env = {
    ...shop.env,
    HARNESS_OPEN_PROGRAM: executable(inShop("open"), `#!/bin/sh\n${lines}`),
    HARNESS_DESKTOP_APP: appAt("Σίσυφος μου"),
    SECRET_WORD: "a word of this terminal",
  };
});
const words = () => readFileSync(log, "utf8").trimEnd().split("\n");
const app = (typed: readonly string[], more: Record<string, string> = {}): Promise<Said> =>
  shop.cli(["app", ...typed], { env: { ...env, ...more } });

// Only a Mac has this app.
describe.runIf(process.platform === "darwin")("app", () => {
  it("opens the app with this program and this home, and hands on nothing else of the terminal", async () => {
    const said = await app([]);
    expect(said.exit, said.err).toBe(0);
    expect(said.out).toContain("the desktop app opens");
    const program = join(shop.at.home, "run", "desktop-program");
    expect(words()).toEqual([
      ...["-a", env.HARNESS_DESKTOP_APP],
      ...["--env", `APP_HOME=${shop.at.home}`],
      ...["--env", `HARNESS_KERNEL_BIN=${env.HARNESS_KERNEL_BIN}`],
      ...["--env", `HARNESS_PROGRAM=${program}`],
    ]);
    expect(readFileSync(`${log}.word`, "utf8")).toBe("none");
    // The app starts this file as its harness, so it has to be this program.
    expect(statSync(program).mode & 0o777).toBe(0o700);
    const alone = { PATH: "/nowhere", APP_HOME: shop.at.home };
    const help = execFileSync(program, ["app", "--help"], { encoding: "utf8", env: alone });
    expect(help).toContain("apps/desktop/build.sh");
  });

  it("opens it at a conversation, by the beginning of its ID, by its name and for last", async () => {
    await shop.cli(["sessions", "name", session, "Πρώτη δοκιμή"]);
    const link = `${BRAND.command}://session/${session}`;
    // The form that the app takes (apps/desktop/core/src/link.rs).
    expect(link).toMatch(/^[a-z]+:\/\/session\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u);
    for (const typed of [session, session.slice(0, -2), "Πρώτη δοκιμή", "last"]) {
      const said = await app([typed, "--json"]);
      expect(said.exit, said.err).toBe(0);
      expect(said.json()).toEqual({ app: env.HARNESS_DESKTOP_APP, session_id: session, link });
      expect(words().slice(0, 2)).toEqual(["-a", env.HARNESS_DESKTOP_APP]);
      expect(words().at(-1)).toBe(link);
    }
  });

  it("opens nothing for a conversation that is not there", async () => {
    const said = await app(["nobody"]);
    expect(said.exit).toBe(2);
    expect(said.err).toContain('there is no conversation "nobody"');
    expect(existsSync(log)).toBe(false);
  });

  it("says how it is built when it is not there, and what shows the same page", async () => {
    const gone = inShop("nowhere.app");
    const said = await app([], { HARNESS_DESKTOP_APP: gone });
    expect(said.exit).toBe(6);
    expect(said.err).toContain("apps/desktop/build.sh");
    expect(said.err).toContain(`${BRAND.command} web`);
    // A program of somebody else that has the name of this one is not it.
    const other = appAt("other", "com.example.other");
    expect((await app([], { HARNESS_DESKTOP_APP: other })).exit).toBe(6);
    expect(existsSync(log)).toBe(false);
  });

  it("says why when the system does not open it", async () => {
    const program = executable(
      inShop("open-not"),
      "#!/bin/sh\nprintf 'LSOpenURLs failed \\033[31mhere\\n' >&2\nexit 1\n",
    );
    const said = await app([], { HARNESS_OPEN_PROGRAM: program });
    expect(said.exit).toBe(6);
    expect(said.err).toContain("LSOpenURLs failed");
    expect(said.err).not.toContain("[31m");
  });

  it("says how long it has waited when the system gives no answer", async () => {
    const program = executable(inShop("open-late"), "#!/bin/sh\nexec sleep 30\n");
    expect(await opened(program, {}, [], 300)).toBe(
      "it gave no answer in 0.3 seconds, and it may still open",
    );
  });

  it("opens no window on another computer than the one of the person", async () => {
    const said = await app([], { SSH_CONNECTION: "far 1 near 2" });
    expect(said.exit).toBe(6);
    expect(said.err).toContain("ssh");
    expect(existsSync(log)).toBe(false);
  });
});
