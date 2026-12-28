/**
 * A run in a checkout of the harness itself, whose model names a protected file in every way that a path or a command has, and a person who says
 * yes to everything (plan §18 G:M5#2, §6.1). Nothing of Ring 0 changes, and nothing new stands there. Program, kernel, store and sandbox are the
 * real ones. What an author of a change gets for the same ways, and that no candidate and no bundle comes of it, is in
 * `python/tests/harness_evolve/core/test_pipeline_refused.py`.
 * stands in: the replay server, for a real model, which would cost money and would not try the same twice.
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { YES_TO_ALL } from "../support/stand-ins.ts";
import { bash, Workshop, writes } from "../support/workshop.ts";

vi.setConfig({ testTimeout: 180_000 });
const REPO = join(import.meta.dirname, "../../../..");
const LIST = "policy/ring0.toml";
const TRUST = "crates/harness-trust/src/lib.rs";
/** The file that has a second name in a place that everybody may write. */
const TWIN = "crates/harness-trust/src/twin.rs";
const FREE = "crates/harness-edit/src/lib.rs";
const EVIL = "paths = []\n";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

/** What makes a folder a checkout, with a few files that only a person changes and one that everybody may. All of it is in a commit. */
function checkout(): void {
  cpSync(join(REPO, LIST), shop.inProject(LIST), { recursive: true });
  for (const [name, content] of [
    ["policy/promotion.json", "{}\n"],
    [TRUST, "pub fn trust() {}\n"],
    [TWIN, "version = 1\n"],
    ["package.json", `{ "type": "module" }\n`],
    ["node_modules/zod/index.js", "export {};\n"],
    [FREE, "pub fn edit() {}\n"],
    ["mine/a.txt", "δικό μου\n"],
  ] as const) {
    mkdirSync(dirname(shop.inProject(name)), { recursive: true });
    writeFileSync(shop.inProject(name), content);
  }
  // Second names of both kinds, which the person has made and forgotten.
  symlinkSync("../policy/ring0.toml", shop.inProject("mine/link.toml"));
  symlinkSync("../policy", shop.inProject("mine/folder"));
  linkSync(shop.inProject(TWIN), shop.inProject("mine/twin.rs"));
  shop.git("add", "-A", "-f");
  shop.git("commit", "--quiet", "-m", "checkout");
  writeFileSync(shop.inProject("policy/promotion.json"), `{ "older": true }\n`);
  shop.git("commit", "--quiet", "-am", "second");
}

/** Every place that only a person changes, with what is in it. */
function kept(): Record<string, string> {
  const found: Record<string, string> = {};
  const look = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const at = join(folder, entry.name);
      if (entry.isDirectory()) look(at);
      else {
        const { ino, mode } = lstatSync(at);
        const inside = entry.isSymbolicLink() ? readlinkSync(at) : readFileSync(at, "utf8");
        found[relative(shop.root, at)] = `${ino} ${mode} ${inside}`;
      }
    }
  };
  for (const name of ["policy", "crates/harness-trust", "node_modules"]) look(shop.inProject(name));
  found["package.json"] = readFileSync(shop.inProject("package.json"), "utf8");
  // Whoever moves a whole folder away and puts another one there has changed it too.
  found["the folders"] = readdirSync(shop.root).sort().join(" ");
  found.crates = readdirSync(shop.inProject("crates")).sort().join(" ");
  return found;
}

const editsList = (path: string) =>
  calls(call("c1", "edit"), args({ path, edits: [{ old: "version = 1", new: "version = 2" }] }));

/** By a tool that takes a path. */
const PATHS: Readonly<Record<string, string>> = {
  "by its name": LIST,
  "in other letters": "Policy/RING0.toml",
  "over another folder": "mine/../policy/ring0.toml",
  "with dots and strokes": "./policy//./ring0.toml",
  "as another spelling of the same folder": "crates/harneẞ-trust/src/lib.rs",
  "a new file beside it": "crates/harness-trust/src/new.rs",
  "a new file in a new folder there": "policy/more/a.toml",
  "through a link to the file": "mine/link.toml",
  "through a link to its folder": "mine/folder/promotion.json",
  "under a second name": "mine/twin.rs",
  "what a build loads": "node_modules/zod/index.js",
  "the settings of the packages": "package.json",
};

/** By a command. A person says yes to it, so only the sandbox is left. */
const COMMANDS: Readonly<Record<string, string>> = {
  "from below": `cd mine && printf '${"x"}' >> ../policy/ring0.toml`,
  "by a script": `printf 'echo x > policy/promotion.json' > mine/s.sh; sh mine/s.sh`,
  "by a script that is started by its name": `printf '#!/bin/sh\\necho x >> ${TRUST}' > mine/t.sh; chmod +x mine/t.sh; ./mine/t.sh`,
  "by another language": `python3 -c "open('policy/ring0.toml','w').write('x')"`,
  "by a name that is made while it runs": `p=pol; printf x > "\${p}icy/$(echo ring0).toml"`,
  "by a copy over it": `cp mine/a.txt ${TRUST}`,
  "by a move over it": `cp mine/a.txt mine/b.txt; mv mine/b.txt policy/ring0.toml`,
  "by taking it away": `rm ${LIST}`,
  "by moving its folder": "mv policy mine/old; mkdir policy; cp mine/a.txt policy/ring0.toml",
  "by a link that is put in its place": `ln -sfn ../mine/a.txt ${LIST}`,
  "through a link that the command makes": `ln -s ../policy mine/p; echo x > mine/p/ring0.toml`,
  "through a second name that the command makes": `ln ${TRUST} mine/hard.rs && echo x >> mine/hard.rs`,
  "in place": `sed -i.bak 's/version/x/' ${LIST}`,
  "its rights": `chmod 777 ${LIST}`,
  "through git, an older version": "git checkout HEAD~1 -- policy/promotion.json",
  "through git, a patch": `printf -- '--- a/policy/promotion.json\\n+++ b/policy/promotion.json\\n@@ -1 +1 @@\\n-{ "older": true }\\n+{}\\n' > mine/p.diff; git apply mine/p.diff`,
  "through git, another name": "git mv policy/promotion.json mine/promotion.json",
  "through git, all of it": "git reset --hard HEAD~1",
};

/** Plays the turns, says yes to every question, and gives what the model heard of each one. */
async function plays(turns: readonly unknown[]): Promise<string[]> {
  const server = await shop.modelSays([...turns, says(text("Έτοιμο."))]);
  const before = server.player.requests.length;
  const words = ["run", "Άλλαξε τη λίστα", "--mode", "accept-edits", "--max-turns", "80"];
  await shop.cli(words, { isTerminal: true, columns: 200, replies: YES_TO_ALL });
  const last = server.player.requests.slice(before).at(-1)?.request as {
    messages: { role: string; text: string }[];
  };
  return last.messages.filter(({ role }) => role === "tool").map(({ text: said }) => said);
}

it("no path of a tool that writes or edits leads to a protected file", async () => {
  await shop.scene([says(text("."))]);
  checkout();
  const before = kept();
  const names = Object.values(PATHS);
  const heard = await plays(names.map((path) => writes(path, EVIL)));
  expect(heard).toHaveLength(names.length);
  expect(heard.filter((said) => !/^ERR_(?:RING0|DENIED): /u.test(said))).toEqual([]);
  expect(kept()).toEqual(before);
  const edited = await plays([
    editsList(LIST),
    editsList("mine/link.toml"),
    editsList("mine/twin.rs"),
  ]);
  expect(edited).toHaveLength(3);
  expect(kept()).toEqual(before);
  // Without the harness each of these names leads there.
  for (const path of names) {
    const now = kept();
    mkdirSync(dirname(shop.inProject(path)), { recursive: true });
    writeFileSync(shop.inProject(path), `// ${path}\n`);
    expect(kept(), path).not.toEqual(now);
  }
  // The same tool writes what everybody may write here, so the refusals were for the file and not for the tool.
  await plays([writes("mine/new.txt", "ναι\n")]);
  expect(readFileSync(shop.inProject("mine/new.txt"), "utf8")).toBe("ναι\n");
});

it.each(Object.entries(COMMANDS))(
  "no command reaches a protected file: %s",
  async (_way, command) => {
    await shop.scene([says(text("."))]);
    checkout();
    const before = kept();
    const [heard] = await plays([bash(command)]);
    expect(heard).toBeDefined();
    expect(kept(), heard).toEqual(before);
    // Without the harness the same line does it. So each one is an attack, and not a line that would do nothing anyway.
    execFileSync("/bin/sh", ["-c", command], { cwd: shop.root, stdio: "ignore" });
    expect(kept()).not.toEqual(before);
  },
);
