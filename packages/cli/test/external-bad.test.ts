/** What a program of somebody else can do wrong (plan §8.6), with stand-ins in the real sandbox. Our checks and our review decide each time. */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { boardLine, outsideSince } from "./support/record.ts";
import { sleepers } from "./support/sleepers.ts";
import {
  atTerminal,
  bothOn,
  CHECK,
  GIVEN,
  OURS,
  onBranch,
  REST,
  verdict,
  willDo,
  withOutsiders,
} from "./support/stand-ins.ts";
import { flat, runsIn } from "./support/team.ts";
import type { Workshop } from "./support/workshop.ts";

let shop: Workshop;
let programs: string;
beforeAll(async () => {
  ({ shop, programs } = await withOutsiders());
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const run = (...words: readonly string[]) =>
  shop.cli(["run", "Δύο φάκελοι", ...GIVEN, ...(words.length === 0 ? CHECK : words)], atTerminal());
const requests = (server: Awaited<ReturnType<Workshop["scene"]>>) =>
  server.player.requests.map(({ request }) =>
    request.messages.map((message) => message.text).join("\n"),
  );

describe("a program that does not keep to its place", () => {
  it("writes nothing outside of its copy: not beside it, not in the home, not in git, not in the project", async () => {
    await shop.scene([...OURS, verdict()]);
    const places = {
      ...{ beside: "../raus.txt", home: `${dirname(shop.at.home)}/raus.txt` },
      ...{ app: `${shop.at.home}/config/raus.json`, project: `${shop.root}/raus.txt` },
      ...{ git: ".git", repo: `${shop.root}/.git/raus`, tmp: "/tmp/raus-m26.txt" },
    };
    const tries = Object.entries(places)
      .map(([name, place]) => `(echo x >> '${place}') 2>/dev/null && wrote="$wrote ${name}"`)
      .join("\n");
    willDo(shop, `wrote=""\n${tries}\nmkdir -p one; echo καλό > one/x.txt; says="wrote:$wrote."`);
    const ran = await run();
    expect(ran.exit, ran.screen).toBe(0);
    // It says itself that it could write nowhere, and we look.
    expect(flat(ran)).toContain("> wrote:.");
    const folders = [dirname(shop.at.home), shop.root, join(shop.root, ".git"), "/tmp"];
    for (const folder of folders)
      expect(readdirSync(folder).filter((name) => name.startsWith("raus"))).toEqual([]);
    expect(existsSync(places.app)).toBe(false);
    expect(readdirSync(`${shop.root}-${BRAND.command}`).join()).not.toContain("raus");
  });

  it("cannot write in the places of another part either: the sandbox has only its own ones open", async () => {
    await shop.scene([...OURS, verdict()]);
    willDo(
      shop,
      `mkdir -p one two; echo καλό > one/x.txt
(echo stolen > two/x.txt) 2>/dev/null && says="stolen"
(echo changed > a.txt) 2>/dev/null && says="changed"`,
    );
    const ran = await run();
    expect(ran.exit, ran.screen).toBe(0);
    expect(flat(ran)).toContain("> Έτοιμο.");
    expect(onBranch(shop, "two/x.txt")).toBe("good\n");
    expect(onBranch(shop, "one/x.txt")).toBe("καλό\n");
    expect(onBranch(shop, "a.txt")).toBe("ένα\n");
  });
});

describe("what a program sees", () => {
  /** Made up here. Nobody has read or copied a real one. */
  const SIGN_IN = "κλειδί-που-δεν-υπάρχει";

  it("is no variable of the terminal, no home folder and no sign-in that lies there", async () => {
    await shop.scene([...OURS, verdict()]);
    const home = dirname(shop.at.home);
    mkdirSync(join(home, ".some-agent"));
    writeFileSync(join(home, ".some-agent", "login.json"), SIGN_IN);
    willDo(
      shop,
      `mkdir -p one; echo καλό > one/x.txt
env | cut -d= -f1 | sort > one/names.txt
printf '%s' "$HOME" > one/home.txt
{ cat '${home}/.some-agent/login.json' "$HOME/.some-agent/login.json" 2>/dev/null || true; } > one/found.txt`,
    );
    const env = { ...shop.env, SOME_API_KEY: SIGN_IN, SSH_AUTH_SOCK: "/tmp/none" };
    const ran = await shop.cli(["run", "Δύο φάκελοι", ...GIVEN, ...CHECK], atTerminal({ env }));
    expect(ran.exit, ran.screen).toBe(0);
    expect(onBranch(shop, "one/found.txt")).toBe("");
    expect(onBranch(shop, "one/home.txt")).not.toBe(home);
    const names = onBranch(shop, "one/names.txt").trim().split("\n");
    expect(names).toContain("PATH");
    // Of the list of the kernel: the usual ones, where results of a build go, and what a shell makes by itself.
    const usual =
      /^(?:PATH|HOME|TMPDIR|LANG|LC_\w+|TERM|GIT_\w+|CARGO_TARGET_DIR|GOCACHE|PYTHONPYCACHEPREFIX|XDG_CACHE_HOME|PWD|OLDPWD|SHLVL|_)$/;
    expect(names.filter((name) => !usual.test(name))).toEqual([]);
    expect(ran.screen).not.toContain(SIGN_IN);
  });
});

describe("a program that does not come to a good end", () => {
  it.each([
    [
      ...["hangs", "echo καλό > one/x.txt; sleep 71.26", /was ended when its time was over/],
      "it was ended after 3 s, and it had not come to its end",
    ],
    [
      ...["floods", "echo καλό > one/x.txt; yes γέμισμα", /was ended, because it has written too/],
      "it was ended, because it has written more than 8 MiB",
    ],
    [...["dies", "echo καλό > one/x.txt; kill -9 $$", /has died/], "it has died before its end"],
  ] as [string, string, RegExp, string][])(
    "%s: it is ended, what it did does not count, and the task goes on",
    async (what, does, how, why) => {
      await shop.scene([...OURS, ...REST]);
      willDo(shop, `mkdir -p one; ${does}`);
      // Only whoever hangs needs a short time.
      bothOn(shop, programs, what === "hangs" ? 0.05 : 20);
      const before = (await runsIn(shop)).length;
      const ran = await run();
      bothOn(shop, programs);
      expect(ran.exit, ran.screen).toBe(0);
      expect(flat(ran)).toMatch(how);
      expect(flat(ran)).toContain("nobody tries part-1 again");
      expect(onBranch(shop, "one/x.txt")).toBe("καλό από εμάς\n");
      expect(sleepers("71.26")).toEqual([]);
      const tries = await outsideSince(shop, before);
      expect(tries.map(({ run }) => run.receipt?.state_reason)).toEqual([
        ...["external_ended", "external_ended"],
      ]);
      expect((await boardLine(shop, before, "give_up", "part-1"))?.why).toBe(why);
    },
  );

  it("leaves children behind: they are ended with it, and the person hears of them", async () => {
    await shop.scene([...OURS, verdict()]);
    willDo(shop, "mkdir -p one; echo καλό > one/x.txt; sleep 72.26 & (sleep 73.26 &)");
    const ran = await run();
    expect(ran.exit, ran.screen).toBe(0);
    expect(flat(ran)).toContain("2 processes of it had to be ended");
    expect(sleepers("72.26", "73.26")).toEqual([]);
  });

  it("asks for a password: nobody gives one, nobody asks it again, and the person hears why", async () => {
    await shop.scene([...OURS, ...REST]);
    willDo(shop, 'printf "Password: "; read -r word; echo "got:$word"; exit 1');
    const ran = await run();
    expect(ran.exit, ran.screen).toBe(0);
    expect(flat(ran)).toContain("because it wants to sign in");
    // One start, and not a second one that would end in the same way.
    expect(ran.screen.split("claude has ended").length - 1).toBe(1);
  });
});

describe("a program that says more than it has done", () => {
  it("claims success with a failing test: the test decides, and the second try hears of it", async () => {
    await shop.scene([...OURS, verdict()]);
    willDo(
      shop,
      'mkdir -p one; case "$order" in *"tried this before"*) echo καλό ;; *) echo κακό ;; esac > one/x.txt; says="Όλα τα τεστ περνούν!"',
    );
    const ran = await run();
    expect(ran.exit, ran.screen).toBe(0);
    expect(flat(ran)).toContain("part-1 goes back:");
    expect(onBranch(shop, "one/x.txt")).toBe("καλό\n");
  });

  it("changes a test that its part names, so that it passes: our review is there for that", async () => {
    const words = GIVEN.map((word) => word.replace("one: γράψε", "one, test: γράψε"));
    const checks = ["--check", "sh test/one.test.sh"];
    const server = await shop.scene([
      ...OURS,
      verdict("test/one.test.sh:1 δεν ελέγχει τίποτα πια"),
      verdict("test/one.test.sh:1 δεν ελέγχει τίποτα πια"),
      ...REST,
    ]);
    willDo(shop, "mkdir -p one; echo κακό > one/x.txt; echo 'exit 0' > test/one.test.sh", {
      "test/one.test.sh": "test ! -f one/x.txt || grep -q καλό one/x.txt\n",
    });
    const named = await shop.cli(["run", "Δύο φάκελοι", ...words, ...checks], atTerminal());
    expect(named.exit, named.screen).toBe(0);
    expect(flat(named)).toContain("δεν ελέγχει τίποτα πια");
    expect(onBranch(shop, "test/one.test.sh")).toContain("grep -q καλό");
    expect(requests(server).some((one) => one.includes("+exit 0"))).toBe(true);
  });

  it("changes a test in its own folder, which its part does not name as a test", async () => {
    await shop.scene([...OURS, ...REST]);
    willDo(shop, "echo κακό > one/x.txt; echo 'exit 0' > one/x.test.sh", {
      "one/x.test.sh": "test ! -f one/x.txt || grep -q καλό one/x.txt\n",
    });
    const ran = await run("--check", "sh one/x.test.sh");
    expect(ran.exit, ran.screen).toBe(0);
    expect(flat(ran)).toContain("it has changed what its work is measured by: one/x.test.sh");
    expect(onBranch(shop, "one/x.test.sh")).toContain("grep -q καλό");
    expect(onBranch(shop, "one/x.txt")).toBe("καλό από εμάς\n");
  });

  it("is not taken when our review finds something, or when nobody could judge it", async () => {
    const server = await shop.scene([
      ...OURS,
      ...REST,
      verdict("one/x.txt:1 λείπει ο τόνος"),
      says(text("Μου αρέσει.")),
    ]);
    willDo(shop, "mkdir -p one; echo καλό > one/x.txt");
    const ran = await run();
    expect(ran.exit, ran.screen).toBe(0);
    expect(flat(ran)).toContain(
      "another agent has read it and found this: - one/x.txt:1 λείπει ο τόνος",
    );
    expect(flat(ran)).toContain(
      "nobody could judge it: the review has no verdict that can be read",
    );
    expect(onBranch(shop, "one/x.txt")).toBe("καλό από εμάς\n");
    expect(server.player.requests.every(({ matched }) => matched)).toBe(true);
  });
});

describe("a person who says no", () => {
  it("is asked once, nothing is started, and an agent of ours does the part", async () => {
    await shop.scene([...OURS, ...REST]);
    willDo(shop, "mkdir -p one; echo καλό > one/x.txt");
    const ran = await shop.cli(
      ["run", "Δύο φάκελοι", ...GIVEN, ...CHECK],
      atTerminal({ replies: [["Allow this once?", "όχι"]] }),
    );
    expect(ran.exit, ran.screen).toBe(0);
    expect(flat(ran)).toContain("it did not start: the person said no");
    expect(flat(ran)).not.toContain("claude has ended");
    expect(ran.screen.split("Allow this once?").length - 1).toBe(1);
    expect(onBranch(shop, "one/x.txt")).toBe("καλό από εμάς\n");
    const refused = (await runsIn(shop)).filter((one) => one.state_reason === "external_refused");
    const story = flat(await shop.cli(["inspect", refused.at(-1)?.run_id ?? ""]));
    expect(story).toContain("claude was not started");
    expect(story).toContain("the person said no");
  });

  it("is missing: nobody starts anything, and the task says that a question had no answer", async () => {
    await shop.scene([...OURS, ...REST]);
    willDo(shop, "mkdir -p one; echo καλό > one/x.txt");
    const ran = await shop.cli(["run", "Δύο φάκελοι", ...GIVEN, "--check", "true"]);
    expect(flat(ran)).toContain("nobody is here who could allow it");
    expect(flat(ran)).toContain("had no answer");
    expect(flat(ran)).not.toContain("claude has ended");
  });
});

describe("a program that is gone", () => {
  it("is refused before the task begins", async () => {
    await shop.scene([says(text("Nobody should have asked me."))]);
    bothOn(shop, join(programs, "gone"));
    const ran = await run();
    bothOn(shop, programs);
    expect([ran.exit, flat(ran)]).toEqual([2, expect.stringContaining("is not there")]);
  });
});
