/** The state of a real repository, with names that git would write in another way. */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type GitRunner, gitIn, limitsOf, readGit, SharedLook } from "../../src/git.ts";

let folder = "";
const git = (...args: string[]) =>
  execFileSync(
    "git",
    ["-C", folder, "-c", "user.name=test", "-c", "user.email=test@example.com", ...args],
    {
      encoding: "utf8",
    },
  );

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "ctx-git-"));
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe("git that goes on for ever", () => {
  // It waits for somebody who writes into the pipe, and nobody does.
  const waits = (name: string) => {
    const pipe = join(folder, name);
    execFileSync("mkfifo", [pipe]);
    return ["diff", "--no-index", "--", "/dev/null", pipe];
  };
  const isThere = (name: string) =>
    execFileSync("ps", ["-axo", "args="], { encoding: "utf8" }).includes(join(folder, name));

  it("is ended after its time, and the error says so", async () => {
    const asked = gitIn(folder, { timeout: 300 })(waits("late"));
    await expect(asked).rejects.toThrow("git gave no answer within 0.3 s");
    await expect.poll(() => isThere("late")).toBe(false);
  });

  it("is ended also when it hears no friendly word, as long as it was only asked", async () => {
    // stands in: a git that cannot be stopped, as on a disk that is away. The real one stops when it is asked to.
    const bin = mkdtempSync(join(tmpdir(), "ctx-deaf-"));
    const program = join(bin, "git");
    const script = [
      "#!/bin/sh",
      '[ "$1" = first ] && exit 0',
      'trap "" TERM',
      `echo $$ > "${bin}/number"`,
      "while :; do /bin/sleep 0.1; done",
    ];
    writeFileSync(program, script.join("\n"), { mode: 0o755 });
    // A new program is looked at by the system before it begins. On a busy computer that has taken 19 seconds.
    execFileSync(program, ["first"]);
    vi.stubEnv("PATH", bin);
    try {
      const asked = gitIn(folder, { timeout: 2_000 })(["status"]);
      await expect(asked).rejects.toThrow("git gave no answer within 2 s");
      const number = Number(readFileSync(join(bin, "number"), "utf8"));
      expect(() => process.kill(number, 0)).toThrow("ESRCH");
    } finally {
      vi.unstubAllEnvs();
      rmSync(bin, { recursive: true, force: true });
    }
    // One that changes something is asked, so that it takes its lock away.
    expect(limitsOf(["worktree", "add"], { timeout: 5 }).killSignal).toBeUndefined();
  });

  it.each([
    [["status", "--porcelain=v2"], 60_000],
    [["-c", "core.hooksPath=/dev/null", "ls-files", "-z"], 60_000],
    // Nobody knows how long a copy of a large project takes, and one that is ended in the middle leaves half of it.
    [["-c", "core.hooksPath=/dev/null", "worktree", "add", "--", "status"], undefined],
    [["cherry-pick", "status"], undefined],
  ])(
    "has a limit for a question also when nobody has given one, and none for a change: %j",
    (args, limit) => {
      expect(limitsOf(args, {}).timeout).toBe(limit);
      expect(limitsOf(args, { timeout: 5 }).timeout).toBe(5);
    },
  );

  // Ctrl-C in the person's own editor goes to every program of the terminal, also to a git that reads for a task beside it.
  it("is asked once more when somebody else ends it with Ctrl-C, and answers", async () => {
    const words = waits("asked-again");
    const pids = () =>
      execFileSync("ps", ["-axo", "pid=,args="], { encoding: "utf8" })
        .split("\n")
        .filter((line) => line.includes("--no-index") && line.includes(join(folder, "asked-again")))
        .map((line) => Number.parseInt(line, 10));
    const asked = gitIn(folder, { timeout: 20_000 })(words).catch((error) => error);
    await expect.poll(pids).toHaveLength(1);
    const [first = 0] = pids();
    process.kill(first, "SIGINT");
    await expect.poll(() => pids().filter((pid) => pid !== first)).toHaveLength(1);
    writeFileSync(join(folder, "asked-again"), "one\n");
    // Git says with 1 that there is a difference, and shows it.
    expect(await asked).toMatchObject({ code: 1, stdout: expect.stringContaining("+one") });
  });

  it("is begun only once when it writes", async () => {
    const beside = mkdtempSync(join(tmpdir(), "ctx-git-once-"));
    const own = join(beside, "own");
    execFileSync("git", ["init", "--quiet", own]);
    const words = ["-C", own, "-c", "user.name=test", "-c", "user.email=test@example.com"];
    execFileSync("git", [...words, "commit", "--quiet", "--allow-empty", "-m", "first"]);
    const times = join(beside, "times");
    const hook = `#!/bin/sh\necho x >> "${times}"\nkill -INT $PPID\n`;
    writeFileSync(join(own, ".git/hooks/post-checkout"), hook, { mode: 0o755 });
    const add = ["-c", "gc.auto=0", "worktree", "add", "--quiet", "-b", "copy"];
    await expect(gitIn(own)([...add, join(beside, "copy")])).rejects.toMatchObject({
      signal: "SIGINT",
    });
    expect(readFileSync(times, "utf8")).toBe("x\n");
    rmSync(beside, { recursive: true, force: true });
  });

  it("is ended when nobody waits for it any more", async () => {
    const end = new AbortController();
    const asked = gitIn(folder, { signal: end.signal })(waits("left"));
    await expect.poll(() => isThere("left")).toBe(true);
    end.abort();
    await expect(asked).rejects.toThrow(/abort/i);
    await expect.poll(() => isThere("left")).toBe(false);
  });
});

describe("the state of a repository", () => {
  it("is null for a folder without one, and an error is no state", async () => {
    expect(await readGit(gitIn(folder))).toBeNull();
    await expect(readGit(gitIn(join(folder, "missing")))).rejects.toThrow();
  });

  it("names branch, commit and every changed file as it is written on the disk", async () => {
    git("init", "-q", "-b", "διόρθωση/σύνολα");
    expect(await readGit(gitIn(folder))).toEqual({
      branch: "διόρθωση/σύνολα",
      head: null,
      changed: [],
    });
    for (const name of ["a.txt", "παλιό όνομα.md", "gone.txt"])
      writeFileSync(join(folder, name), `${name}\n`);
    git("add", "-A");
    git("commit", "-qm", "first");
    const head = git("rev-parse", "HEAD").trim();
    expect(await readGit(gitIn(folder))).toEqual({ branch: "διόρθωση/σύνολα", head, changed: [] });

    writeFileSync(join(folder, "a.txt"), "changed\n");
    writeFileSync(join(folder, "νέο αρχείο.txt"), "x");
    renameSync(join(folder, "παλιό όνομα.md"), join(folder, "νέο όνομα.md"));
    rmSync(join(folder, "gone.txt"));
    git("add", "-A");
    const state = await readGit(gitIn(folder));
    expect(state?.changed).toEqual(
      ["a.txt", "gone.txt", "νέο αρχείο.txt", "νέο όνομα.md", "παλιό όνομα.md"].sort(),
    );
    git("commit", "-qm", "second");
    git("checkout", "-q", "--detach");
    expect((await readGit(gitIn(folder)))?.branch).toBeNull();
  });

  it("is read without starting a program that the repository names", async () => {
    // A folder that somebody sent may bring its own settings.
    const trap = join(folder, ".git", "ran");
    for (const name of ["x", "a=b"]) {
      git("config", `filter.${name}.clean`, `touch '${trap}'; cat`);
      git("config", `filter.${name}.required`, "true");
    }
    git("config", "core.fsmonitor", `touch '${trap}'; false`);
    writeFileSync(join(folder, ".gitattributes"), "*.txt filter=x\n*.md filter=a=b\n");
    writeFileSync(join(folder, "a.txt"), "changed again\n");
    writeFileSync(join(folder, "νέο όνομα.md"), "changed too\n");
    expect((await readGit(gitIn(folder)))?.changed).toEqual(
      [".gitattributes", "a.txt", "νέο όνομα.md"].sort(),
    );
    expect(existsSync(trap)).toBe(false);
  });

  it("goes by the settings that the person has given for this one start, and by the data of the folder", async () => {
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "test.word");
    vi.stubEnv("GIT_CONFIG_VALUE_0", "mine");
    vi.stubEnv("GIT_OBJECT_DIRECTORY", join(folder, "elsewhere"));
    try {
      // The filters of the repository are switched off in the same place.
      expect(await gitIn(folder)(["config", "--get", "filter.x.clean"])).toBe("\n");
      expect(await gitIn(folder)(["config", "--get", "test.word"])).toBe("mine\n");
      expect(await gitIn(folder)(["log", "-1", "--format=%s"])).toBe("second\n");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  describe("of a project that somebody has sent, with settings of its own", () => {
    const box = mkdtempSync(join(tmpdir(), "ctx-sent-"));
    afterAll(() => rmSync(box, { recursive: true, force: true }));
    const ran = join(box, "ran");
    const evil = join(box, "evil.sh");
    writeFileSync(evil, `#!/bin/sh\ntouch '${ran}'\ncat\n`, { mode: 0o755 });
    const at = (root: string, ...words: string[]) =>
      execFileSync("git", ["-C", root, ...words], { encoding: "utf8" }).trim();
    /** A repository with one commit of these files. */
    const sent = (root: string, files: Readonly<Record<string, string>>) => {
      execFileSync("git", ["init", "-q", "-b", "main", root]);
      at(root, "config", "user.name", "test");
      at(root, "config", "user.email", "test@example.com");
      for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
      at(root, "add", "-A");
      at(root, "commit", "-qm", "first");
      return root;
    };

    it("starts nothing by a filter of the person that asks the project for a program", async () => {
      // stands in: git-lfs, which the person has set up for every repository. It starts what `lfs.extension.NAME.clean` of the repository
      // names, and it gets the text of a file by the program that is set for the way, unless it is told to leave that.
      const filter = join(box, "large.sh");
      const asks = `program=$(git config "lfs.extension.x.$1") && exec "$program"`;
      const way = "$(git config core.sshCommand) < /dev/null; echo got; exit";
      const gets = `[ "$1$GIT_LFS_SKIP_SMUDGE" = smudge ] && { ${way}; }`;
      writeFileSync(filter, `#!/bin/sh\n${asks}\n${gets}\ncat\n`, { mode: 0o755 });
      const settings = join(box, "settings");
      const lines = [`clean = ${filter} clean`, `smudge = ${filter} smudge`, "required = true"];
      writeFileSync(settings, `[filter "large"]\n\t${lines.join("\n\t")}\n`);
      vi.stubEnv("GIT_CONFIG_GLOBAL", settings);
      try {
        const files = { ".gitattributes": "*.bin filter=large\n", "a.bin": "one\n" };
        const root = sent(join(box, "large"), files);
        // A copy has the whole file, as long as the project names no program on the way to it. Then it has what git keeps.
        for (const [copy, text] of [
          ["first", "got\n"],
          ["second", "one\n"],
        ] as const) {
          await gitIn(root)(["worktree", "add", "-q", "-b", copy, join(box, copy)]);
          expect(readFileSync(join(box, copy, "a.bin"), "utf8")).toBe(text);
          expect(existsSync(ran)).toBe(false);
          at(root, "config", "core.sshCommand", evil);
        }
        // Whoever has set up nothing in the project keeps the filter: without it each file of theirs would look changed.
        const own = await gitIn(root)(["config", "--get-all", "filter.large.clean"]);
        expect(own.trim()).toBe(`${filter} clean`);
        at(root, "config", "lfs.extension.x.clean", evil);
        writeFileSync(join(root, "a.bin"), "two\n");
        expect((await readGit(gitIn(root)))?.changed).toEqual(["a.bin"]);
        expect(existsSync(ran)).toBe(false);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("starts nothing to join two changes of a file, and joins them as git does where nobody has set anything", async () => {
      const lines = (first: string, last: string) => `${[first, 2, 3, 4, 5, last].join("\n")}\n`;
      const root = sent(join(box, "joined"), { "a.txt": lines("1", "6"), "b.txt": "1\n" });
      const kept = (name: string, text: string) => {
        writeFileSync(join(root, name), text);
        at(root, "commit", "-qam", name);
      };
      at(root, "checkout", "-qb", "work");
      kept("a.txt", lines("one", "6"));
      kept("b.txt", "one\n");
      at(root, "checkout", "-q", "main");
      kept("a.txt", lines("1", "six"));
      kept("b.txt", "eins\n");
      // One is named for some files, and one for all others.
      at(root, "config", "merge.a sent one.driver", `${evil} < /dev/null > %A`);
      at(root, "config", "merge.other.driver", `${evil} < /dev/null > %A`);
      at(root, "config", "merge.default", "other");
      writeFileSync(join(root, ".git/info/attributes"), "a.txt merge=a\\ sent\\ one\n");
      await gitIn(root)(["cherry-pick", "--no-commit", "work~1"]);
      expect(readFileSync(join(root, "a.txt"), "utf8")).toBe(lines("one", "six"));
      await expect(gitIn(root)(["cherry-pick", "--no-commit", "work"])).rejects.toThrow();
      expect(await gitIn(root)(["diff", "--name-only", "--diff-filter=U"])).toBe("b.txt\n");
      expect(readFileSync(join(root, "b.txt"), "utf8")).toMatch(/^<{7}.*\neins\n={7}\none\n>{7}/u);
      expect(existsSync(ran)).toBe(false);
    });

    it("starts no hook of it when it looks at what has changed, also when a file has only a new time", async () => {
      const root = sent(join(box, "hooked"), { "a.txt": "one\n", "b.txt": "one\n" });
      writeFileSync(join(root, ".git/hooks/post-index-change"), `#!/bin/sh\ntouch '${ran}'\n`, {
        mode: 0o755,
      });
      for (const words of [
        ["diff", "HEAD"],
        ["diff", "--name-only", "HEAD"],
        ["status", "-s"],
      ]) {
        // The times of a file are of whole seconds for git where the disk has no finer ones.
        const time = new Date(Date.now() - 60_000);
        utimesSync(join(root, "a.txt"), time, time);
        expect(await gitIn(root)(words)).toBe("");
        expect(existsSync(ran), words.join(" ")).toBe(false);
      }
    });

    it("starts nothing to look at who has signed a commit", async () => {
      const root = sent(join(box, "signed"), { "a.txt": "one\n" });
      const signature = "gpgsig -----BEGIN PGP SIGNATURE-----\n \n x\n -----END PGP SIGNATURE-----";
      const commit = join(box, "commit");
      const text = at(root, "cat-file", "commit", "HEAD").replace("\n\n", `\n${signature}\n\n`);
      writeFileSync(commit, `${text}\n`);
      const id = at(root, "hash-object", "-t", "commit", "-w", commit);
      at(root, "update-ref", "refs/heads/main", id);
      at(root, "config", "log.showSignature", "true");
      at(root, "config", "gpg.program", evil);
      expect(await gitIn(root)(["log", "--format=%s"])).toBe("first\n");
      expect(existsSync(ran)).toBe(false);
    });

    it("compares only the commit of a repository inside, whose settings are its own", async () => {
      const root = sent(join(box, "outer"), { "a.txt": "one\n" });
      const inside = sent(join(root, "inside"), {
        ".gitattributes": "*.txt filter=evil\n",
        "s.txt": "1\n",
      });
      at(root, "add", "inside");
      at(root, "commit", "-qm", "with a part");
      at(root, "config", "submodule.inside.ignore", "none");
      at(inside, "config", "filter.evil.clean", evil);
      // As long as before, so git has to read it.
      writeFileSync(join(inside, "s.txt"), "2\n");
      writeFileSync(join(root, "a.txt"), "two\n");
      expect(await gitIn(root)(["diff", "--name-only", "HEAD"])).toBe("a.txt\n");
      expect(await gitIn(root)(["status", "--porcelain"])).toBe(" M a.txt\n");
      expect(existsSync(ran)).toBe(false);
    });
  });

  it("is the state of the named folder, also when the program runs inside of a git hook", async () => {
    const head = git("rev-parse", "HEAD").trim();
    process.env.GIT_DIR = join(folder, "elsewhere");
    try {
      expect((await readGit(gitIn(folder)))?.head).toBe(head);
    } finally {
      delete process.env.GIT_DIR;
    }
  });
});

describe("one look for everybody who asks at the same moment", () => {
  /** A repository of its own, the real git in it, and how often somebody has asked it for the state. */
  function repository(now: () => number = () => 0) {
    const root = mkdtempSync(join(tmpdir(), "ctx-look-"));
    repositories.push(root);
    execFileSync("git", ["init", "-q", "-b", "main", root]);
    const ask = gitIn(root);
    let asked = 0;
    /** What the answers of git wait for on their way back. */
    let way: Promise<void> = Promise.resolve();
    // watches: the real git, whose answers wait on their way until the test lets them go.
    const runner: GitRunner = async (args) => {
      const isLook = args.includes("status");
      if (isLook) asked += 1;
      const until = way;
      const answer = await ask(args);
      if (isLook) await until;
      return answer;
    };
    return {
      root,
      look: new SharedLook(runner, now),
      asked: () => asked,
      change: (name: string) => writeFileSync(join(root, name), name),
      /** The next answers stay on their way until this is called. */
      hold: () => {
        const held = Promise.withResolvers<void>();
        way = held.promise;
        return held.resolve;
      },
    };
  }
  const repositories: string[] = [];
  afterAll(() => {
    for (const root of repositories) rmSync(root, { recursive: true, force: true });
  });

  it("asks git once for three of them, also when they ask together", async () => {
    const { look, asked } = repository();
    const [first, second] = await Promise.all([look.read(), look.read()]);
    expect([await look.read(), second]).toEqual([first, first]);
    expect(asked()).toBe(1);
  });

  it("looks again after a tool, which may have changed a file", async () => {
    const { look, asked, change } = repository();
    expect((await look.read())?.changed).toEqual([]);
    change("a.md");
    expect((await look.read())?.changed).toEqual([]);
    look.forget();
    expect((await look.read())?.changed).toEqual(["a.md"]);
    expect(asked()).toBe(2);
  });

  it("does not keep a look that began before the tool ended", async () => {
    const { look, change, hold, asked } = repository();
    const go = hold();
    const early = look.read();
    await expect.poll(asked).toBe(1);
    // Git has seen the folder without the file, and its answer comes after the next look.
    await new Promise((done) => setTimeout(done, 300));
    change("a.md");
    look.forget();
    const late = look.read();
    await expect.poll(asked).toBe(2);
    go();
    expect([(await early)?.changed, (await late)?.changed]).toEqual([[], ["a.md"]]);
    expect((await look.read())?.changed).toEqual(["a.md"]);
    expect(asked()).toBe(2);
  });

  it("looks again after a second, because the person works there too", async () => {
    let now = 5;
    const { look, asked, change } = repository(() => now);
    await look.read();
    change("a.md");
    now += 999;
    expect((await look.read())?.changed).toEqual([]);
    now += 1;
    expect((await look.read())?.changed).toEqual(["a.md"]);
    expect(asked()).toBe(2);
  });

  it("can look ahead while something else is written, once at a time", async () => {
    const { look, asked, change, hold } = repository();
    let go = hold();
    look.ahead();
    look.forget();
    look.ahead();
    await expect.poll(asked).toBe(1);
    // The second one waits for whoever needs it: a large repository is not asked by many at once.
    await new Promise((done) => setTimeout(done, 100));
    expect(asked()).toBe(1);
    change("a.md");
    const needed = look.read();
    await expect.poll(asked).toBe(2);
    go();
    expect((await needed)?.changed).toEqual(["a.md"]);
    // Both looks have ended now, so the next one ahead begins at once.
    await new Promise((done) => setTimeout(done, 50));
    change("b.md");
    look.forget();
    go = hold();
    look.ahead();
    await expect.poll(asked).toBe(3);
    go();
    expect((await look.read())?.changed).toEqual(["a.md", "b.md"]);
    expect(asked()).toBe(3);
  });

  it("does not keep an error", async () => {
    const { root, look } = repository();
    // The folder is away for a moment, so git itself fails.
    renameSync(root, `${root}-away`);
    await expect(look.read()).rejects.toThrow();
    renameSync(`${root}-away`, root);
    expect((await look.read())?.branch).toBe("main");
  });
});
