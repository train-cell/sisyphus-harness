/**
 * The two answers of `doctor` (plan §15, H12). The person at the terminal reads the real names, with a command that can be copied. What a
 * program reads (`--json`) is pasted into reports, so nothing in it names the person, a folder of this computer, a model, a provider or a
 * key. No kernel is started here: a home without a state has none.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { folderWith, removeFolders } from "../../importers/test/support/folder.ts";
import { kernelBinary } from "../../protocol/test/client/support/real-kernel.ts";
import { findingsOf } from "../src/doctor/checks.ts";
import { cleaned } from "../src/doctor/clean.ts";
import { KernelDoor } from "../src/kernel.ts";
import { cli } from "./support/terminal.ts";
import { type Told, unsaidIn } from "./support/told.ts";

const { PATH = "" } = process.env;
const NAME = "Γιάννης Παπαδόπουλος";
const MAIL = "giannis.papadopoulos@example.com";

afterEach(removeFolders);

/** The home folder of a person whose name stands in it, and the app folder in it, with a space and the signs that a shell reads. */
function person() {
  const home = join(folderWith({}), "giannis.p");
  const appHome = join(home, "Τα $(δικά) `μου` it's");
  mkdirSync(appHome, { recursive: true, mode: 0o700 });
  const env = { PATH, HOME: home, APP_HOME: appHome, HARNESS_KERNEL_BIN: kernelBinary() };
  const models = (settings: unknown) => {
    mkdirSync(join(appHome, "config"), { recursive: true });
    writeFileSync(join(appHome, "config/models.json"), JSON.stringify(settings));
  };
  return { home, appHome, env, models };
}

const PROVIDER = {
  id: "giannis-server",
  dialect: "openai",
  base_url: "http://127.0.0.1:9",
  secret: "giannis-key",
  models: [{ id: `μοντέλο-${MAIL}`, context_window: null, max_output_tokens: null, price: null }],
};

it("says the real folder at the terminal, and the command that closes it stays in one line and does it", async () => {
  const { appHome, env } = person();
  const closed = await cli(["doctor", "--no-servers"], { env, columns: 400 });
  expect(closed.out).toContain(`${appHome}, only for you`);

  chmodSync(appHome, 0o755);
  const open = await cli(["doctor", "--no-servers"], { env, columns: 40 });
  expect(open.exit).toBe(6);
  const command = open.out.split("\n").find((line) => line.includes("chmod"));
  expect(command?.replace(/^ *→ /, "")).toMatch(/^chmod 700 '/);
  // As a person would do it: the line goes into a shell as it stands.
  execFileSync("/bin/sh", ["-c", command?.replace(/^ *→ /, "") ?? "false"]);
  expect(statSync(appHome).mode & 0o777).toBe(0o700);
});

it("says which part of the folder is closed for the program itself, and the command that opens it does it", async () => {
  const { appHome, env } = person();
  const config = join(appHome, "config");
  mkdirSync(config, { mode: 0o500 });
  const closed = await cli(["doctor", "--no-servers"], { env, columns: 400 });
  const report = await cli(["doctor", "--no-servers", "--json"], { env });
  expect(closed.exit).toBe(6);
  expect(closed.out).toContain(`config in ${appHome} is closed for this program`);
  const { checks } = report.json() as { checks: { id: string; key: string; next: string }[] };
  const found = checks.find(({ id }) => id === "home");
  expect(found?.key).toBe("home.closed");
  expect(found?.next).not.toContain("giannis");
  // Neither does the sentence itself name the home folder of the person.
  expect(report.out).not.toContain("giannis");
  const command = closed.out.split("\n").find((line) => line.includes("chmod"));
  execFileSync("/bin/sh", ["-c", command?.replace(/^ *→ /, "") ?? "false"]);
  expect(statSync(config).mode & 0o777).toBe(0o700);
  const open = await cli(["doctor", "--no-servers"], { env, columns: 400 });
  expect(open.out).toContain(`${appHome}, only for you`);
});

it("names in --json no folder, no person, no model, no provider and no key, also for an open folder", async () => {
  const { appHome, home, env, models } = person();
  models({
    default: `giannis-server/μοντέλο-${MAIL}`,
    providers: [PROVIDER],
    ask_ports: [],
  });
  chmodSync(appHome, 0o755);
  const at = await cli(["doctor", "--no-servers"], { env, columns: 400 });
  // The person reads them, so they are there to be left out.
  for (const word of [appHome, MAIL]) expect(at.out).toContain(word);

  const said = await cli(["doctor", "--no-servers", "--json"], { env });
  const { checks } = said.json() as { checks: { id: string; state: string; says: string }[] };
  expect(checks.find(({ id }) => id === "home")).toMatchObject({
    state: "missing",
    says: "others may look into ~/Τα $(δικά) `μου` it's",
  });
  expect(checks.find(({ id }) => id === "models")?.says).toMatch(/^a model is used/);
  for (const word of [appHome, home, "giannis", MAIL, "μοντέλο"])
    expect(said.out, word).not.toContain(word);
});

it("tells a page what each sentence is about, as the sentence says it, and a report nothing of it", async () => {
  const { appHome, env, models } = person();
  models({ default: null, providers: [PROVIDER], ask_ports: [] });
  const mcpServers = { "giannis-notes": { command: "npx", args: ["-y", "notes-server"] } };
  for (const [file, content] of Object.entries({
    "mcp.json": { mcpServers },
    "code.json": { trusted: "no list" },
    "network.json": { proxy: "http://proxy.example:3128", names: "proxy" },
  }))
    writeFileSync(join(appHome, "config", file), JSON.stringify(content), { mode: 0o600 });
  chmodSync(appHome, 0o755);
  const door = new KernelDoor(env);
  const { signal } = new AbortController();
  const found = (isReport: boolean) =>
    findingsOf({ env, kernel: door, signal, asksServers: false, isReport });
  const forPage: readonly Told[] = await found(false);
  const of = (id: string) => forPage.find((one) => one.id === id)?.values;
  expect(forPage.flatMap(unsaidIn)).toEqual([]);
  expect(of("home")).toEqual({ place: appHome, commands: [expect.stringMatching(/^chmod 700 '/)] });
  expect(of("models")).toMatchObject({ models: 1, providers: 1 });
  expect(of("servers")).toMatchObject({ servers: ["giannis-notes"], option: "--prefix=/" });
  expect(of("network")).toEqual({
    ...{ proxy: "proxy.example:3128", has_certificates: false, takes_names: true },
  });
  expect(of("code")).toEqual({ why: { kind: "wrong_word", word: "trusted", server: null } });
  const said = forPage.find(({ id }) => id === "code")?.says;
  expect(said).toContain('does not count: "trusted" is a list of folders.');
  // No state, so no kernel: the numbers of this computer are not known yet.
  expect(of("measured")).toMatchObject({ at_once: null });
  const report: readonly Told[] = await found(true);
  expect(report.map(({ key }) => key)).toEqual(forPage.map(({ key }) => key));
  expect(report.filter((one) => "values" in one)).toEqual([]);
});

it("gives in --json the code of a check that broke, and at the terminal its words, which quote the file", async () => {
  const { env, models } = person();
  models({ default: `${NAME}/${MAIL}`, providers: [PROVIDER], ask_ports: [] });
  expect((await cli(["doctor", "--no-servers"], { env, columns: 400 })).out).toContain(MAIL);
  const said = await cli(["doctor", "--no-servers", "--json"], { env });
  const { checks } = said.json() as { checks: { id: string; says: string; next: string }[] };
  expect(checks.find(({ id }) => id === "models")).toMatchObject({
    says: "it broke: ERR_USAGE",
    next: expect.stringContaining("doctor"),
  });
  for (const word of [NAME, MAIL, "giannis"]) expect(said.out, word).not.toContain(word);
});

it("takes a name out of any text in both ways to write its accents, and leaves the folder of somebody else", () => {
  const personal = { home: "/Χρήστες/Γιάννης", names: ["Γιάννης", "ann"] };
  const { value, tally } = cleaned(
    {
      composed: "/Χρήστες/Γιάννης/έργο",
      apart: "/Χρήστες/Γιάννης/έργο".normalize("NFD"),
      alone: ["του Γιάννης".normalize("NFD"), 3, null],
      other: "/Χρήστες/Γιάννης-2 and planning",
    },
    personal,
  );
  expect(value).toEqual({
    composed: "~/έργο",
    apart: "~/έργο",
    alone: ["του [name]", 3, null],
    other: "/Χρήστες/[name]-2 and planning",
  });
  expect(tally).toEqual({ credentials: 0, home: 2, names: 2 });
});

it("says of a git that never answers, and that hears no friendly word, that it was too slow, and goes on", async () => {
  const { home, env } = person();
  const bin = join(home, "bin");
  mkdirSync(bin);
  // stands in: a git that cannot be stopped, as on a disk that is away. The real one stops when it is asked to.
  const script = [
    "#!/bin/sh",
    '[ "$1" = first ] && exit 0',
    'trap "" TERM',
    `echo $$ > "${bin}/number"`,
    "while :; do /bin/sleep 0.1; done",
  ];
  writeFileSync(join(bin, "git"), script.join("\n"), { mode: 0o755 });
  // A new program is looked at by the system before it begins. On a busy computer that has taken 19 seconds.
  execFileSync(join(bin, "git"), ["first"]);
  const said = await cli(["doctor", "--no-servers"], {
    env: { ...env, PATH: `${bin}:${PATH}` },
    columns: 400,
  });
  expect(said.out).toMatch(/Git +it gave no answer in 10 seconds/);
  // And it is not left behind.
  const number = Number(readFileSync(join(bin, "number"), "utf8"));
  expect(() => process.kill(number, 0)).toThrow("ESRCH");
});

it("names the servers that start with npx and look into a project first, and a report has only their number", async () => {
  const { appHome, env } = person();
  const servers = (all: unknown) =>
    writeFileSync(join(appHome, "config/mcp.json"), JSON.stringify({ mcpServers: all }), {
      mode: 0o600,
    });
  mkdirSync(join(appHome, "config"), { mode: 0o700 });
  const shut = { command: "npx", args: ["--prefix=/", "-y", "rain-server"] };
  servers({ rain: shut });
  expect((await cli(["doctor", "--no-servers"], { env, columns: 400 })).out).not.toContain(
    "Tool servers",
  );
  servers({ rain: shut, "giannis-notes": { command: "npx", args: ["-y", "notes-server"] } });
  const said = await cli(["doctor", "--no-servers"], { env, columns: 400 });
  expect(said.out).toMatch(/Tool servers .*npx looks into the project first/u);
  expect(said.out).toContain("giannis-notes");
  expect(said.out).toContain("write --prefix=/ right behind npx in config/mcp.json");
  const report = await cli(["doctor", "--no-servers", "--json"], { env });
  const { checks } = report.json() as { checks: { id: string; key: string; says: string }[] };
  const found = checks.find(({ id }) => id === "servers");
  expect(found).toMatchObject({
    key: "servers.npx",
    state: "limited",
    next_key: "servers.npx.next",
  });
  expect(found?.says).toContain("1 server");
  expect(report.out).not.toContain("giannis");
});
