/**
 * A commit that a task makes (plan Appendix B, sandbox: "The kernel makes the commit"; D164). The project, git, the kernel and the run are real,
 * and the model is played. The sandbox keeps the data of git closed, so the harness itself makes a plain commit, after the yes of a person.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { GitCommits } from "../src/work/commit.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;
const { GIT_CONFIG_GLOBAL } = process.env;
beforeAll(async () => {
  // Whose name stands in the settings of this computer is nothing for a test.
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(async () => {
  if (GIT_CONFIG_GLOBAL === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = GIT_CONFIG_GLOBAL;
  await shop.close();
});

const put = (name: string, content: string) => writeFileSync(shop.inProject(name), content);
const git = (...words: string[]) => shop.git(...words).trim();
type Scene = Awaited<ReturnType<Workshop["scene"]>>;
/** What the model has heard of its last call. */
const heard = ({ player }: Scene) =>
  (player.requests.at(-1)?.request.messages ?? [])
    .slice(-2)
    .map((one) => one.text)
    .join("\n");
const ASKS = "Allow this once?";
type Replies = [string, string | (() => string)][];
const sits = (...replies: Replies) => ({ isTerminal: true, replies });
const yes = sits([ASKS, "y"]);
/** The person of this project, as git knows them. */
const isKnown = () => {
  shop.git("config", "user.name", "Ένας Άνθρωπος");
  shop.git("config", "user.email", "person@example.org");
};
async function scene(command: string, more: string[] = []) {
  const server = await shop.scene([
    bash(command),
    ...more.map((one, at) => bash(one, `m${at}`)),
    says(text("Τέλος.")),
  ]);
  isKnown();
  return server;
}
const run = (given: Parameters<Workshop["cli"]>[1] = yes, ...words: string[]) =>
  shop.cli(["run", "--mode", "accept-edits", "--no-check", ...words, "Κάνε commit"], given);

describe("a commit of a task", () => {
  it("is made once after one yes, with the files that the question has shown and the name of the person", async () => {
    const server = await scene(
      `git add a.txt "νέο αρχείο.txt" && git commit -m "Δύο αλλαγές" -m 'Γιατί: έτσι.\n\nCo-Authored-By: A Model <m@example.org>'`,
    );
    put("a.txt", "δύο\n");
    put("νέο αρχείο.txt", "x\n");
    put("other.txt", "not mine\n");
    const before = git("rev-parse", "HEAD");
    const said = await run();
    expect(said.exit).toBe(0);
    // The question says what goes in, and to which branch.
    expect(said.out + said.err).toMatch(/on main/u);
    expect(said.out + said.err).toMatch(/M a\.txt/u);
    expect(said.out + said.err).toMatch(/A νέο αρχείο\.txt/u);
    expect(git("log", "-1", "--format=%an|%ae|%cn|%B")).toBe(
      "Ένας Άνθρωπος|person@example.org|Ένας Άνθρωπος|Δύο αλλαγές\n\nΓιατί: έτσι.",
    );
    expect(git("rev-parse", "HEAD~1")).toBe(before);
    expect(
      git("show", "--format=", "--name-only", "-z", "HEAD").split("\0").filter(Boolean).sort(),
    ).toEqual(["a.txt", "νέο αρχείο.txt"].sort());
    expect(git("status", "--porcelain")).toBe("?? other.txt");
    expect(git("fsck", "--strict")).toBe("");
    expect(heard(server)).toMatch(/committed [0-9a-f]{7,} on main/u);
    expect(git("reflog", "-1", "--format=%gs")).toBe("commit: Δύο αλλαγές");
  });

  it("is not made after a no, and where nobody can answer, and nothing of it stays", async () => {
    for (const given of [sits([ASKS, "n"]), {}]) {
      const server = await scene("git add -A && git commit -m x");
      put("a.txt", "δύο\n");
      const [before, objects] = [git("rev-parse", "HEAD"), git("count-objects")];
      await run(given);
      expect([git("rev-parse", "HEAD"), git("count-objects")]).toEqual([before, objects]);
      expect(git("diff", "--cached", "--name-only")).toBe("");
      expect(heard(server)).toMatch(/not allowed/u);
    }
  });

  it("takes what the person has staged as git does, and only that without git add", async () => {
    await scene("git commit -m 'only staged'");
    put("a.txt", "staged\n");
    shop.git("add", "a.txt");
    put("a.txt", "later\n");
    await run();
    expect(git("show", "HEAD:a.txt")).toBe("staged");
    expect(git("diff", "--name-only")).toBe("a.txt");
  });

  it("tells the model at once, without a question, what cannot be done and who can", async () => {
    const cases: [string, () => void, RegExp][] = [
      ["git add -A && git commit -m x", () => undefined, /nothing to commit/u],
      [
        "npm test; git add -A && git commit -m x",
        () => put("a.txt", "2\n"),
        /command of their own/u,
      ],
      [
        `git commit -am 'key sk-ant-api03-${"aB3".repeat(31)}AA'`,
        () => put("a.txt", "2\n"),
        /words.*key/u,
      ],
      ["git commit --no-verify -am x", () => put("a.txt", "2\n"), /--no-verify/u],
      ["git add ../x && git commit -m x", () => put("a.txt", "2\n"), /outside of the project/u],
      // A name with a star is a name. The person never sees which files a pattern would take.
      ["git add 'a*' && git commit -m x", () => put("a.txt", "2\n"), /a\*/u],
      ["git add none.txt && git commit -m x", () => put("a.txt", "2\n"), /none\.txt/u],
      ["git add .env && git commit -m x", () => put(".env", "A=1\n"), /\.env.*keys/su],
      [
        "git add -A && git commit -m x",
        () => put("b.txt", `one\nkey = "sk-ant-api03-${"aB3".repeat(31)}AA"\n`),
        /b\.txt.*key/su,
      ],
      [
        "git add -A && git commit -m x",
        () => {
          put("a.txt", "2\n");
          shop.git("checkout", "--quiet", "--detach");
        },
        /no branch/u,
      ],
      [
        "git add -A && git commit -m x",
        () => {
          put("a.txt", "2\n");
          shop.git("config", "commit.gpgSign", "true");
        },
        /sign/u,
      ],
      [
        "git add -A && git commit -m x",
        () => {
          put("a.txt", "2\n");
          shop.git("config", "--unset", "user.email");
        },
        /user\.email/u,
      ],
      [
        "git add -A && git commit -m x",
        () => {
          put("a.txt", "2\n");
          mkdirSync(shop.inProject(".husky"), { recursive: true });
          put(".husky/pre-commit", "#!/bin/sh\ntouch ran\n");
          chmodSync(shop.inProject(".husky/pre-commit"), 0o755);
          shop.git("config", "core.hooksPath", ".husky");
        },
        /pre-commit.*user.*terminal/su,
      ],
      [
        "git add -A && git commit -m x",
        () => {
          put("a.txt", "2\n");
          shop.git("config", "hook.look.command", "touch ran");
          shop.git("config", "hook.look.event", "pre-commit");
        },
        /settings of git.*user.*terminal/su,
      ],
      [
        "git add -A && git commit -m x",
        () => {
          put("a.txt", "2\n");
          const hook = shop.inProject(".git/hooks/reference-transaction");
          writeFileSync(hook, "#!/bin/sh\ntouch ran\n", { mode: 0o755 });
        },
        /reference-transaction.*terminal/su,
      ],
    ];
    for (const [command, prepare, told] of cases) {
      const server = await scene(command);
      prepare();
      const before = git("rev-parse", "HEAD");
      const said = await run(sits());
      expect([command, heard(server)]).toEqual([command, expect.stringMatching(told)]);
      expect(said.out + said.err).not.toContain(ASKS);
      expect(git("rev-parse", "HEAD")).toBe(before);
    }
  });

  it("is not made when the files are other ones after the question, and says so", async () => {
    const server = await scene("git add -A && git commit -m x");
    put("a.txt", "δύο\n");
    const before = git("rev-parse", "HEAD");
    const changed = () => {
      put("a.txt", "three, while the question stood there\n");
      return "y";
    };
    await run(sits([ASKS, changed]));
    expect(git("rev-parse", "HEAD")).toBe(before);
    expect(heard(server)).toMatch(/files have changed since/u);
    const other = await scene("git add -A && git commit -m x");
    put("a.txt", "δύο\n");
    const committed = () => {
      shop.git("commit", "--quiet", "--allow-empty", "-m", "by the person");
      return "y";
    };
    await run(sits([ASKS, committed]));
    expect(git("log", "-1", "--format=%s")).toBe("by the person");
    expect(heard(other)).toMatch(/main has changed since/u);
  });

  it("asks nobody when a rule of the person allows it, and a rule that forbids it holds", async () => {
    for (const [decision, title] of [
      ["allow", "by my rule"],
      ["deny", "first"],
    ]) {
      await scene("git add -A && git commit -m 'by my rule'");
      put("a.txt", "δύο\n");
      writeFileSync(
        `${shop.at.home}/config/rules.toml`,
        `version = 1\npolicy_version = "1.0.0"\n\n[[command]]\nid = "commits"\ndecision = "${decision}"\nprefix = ["git", "commit"]\nreason = "mine"\nmatch = ["git commit -m x"]\nnot_match = ["git log"]\n`,
        { mode: 0o600 },
      );
      const said = await run(sits());
      rmSync(`${shop.at.home}/config/rules.toml`);
      expect(said.out + said.err).not.toContain(ASKS);
      expect(git("log", "-1", "--format=%s")).toBe(title);
    }
  });

  it("ends nothing that has begun, and says which program of the project did not run after it", async () => {
    const merging = await scene("git commit -m merged");
    shop.git("switch", "--quiet", "-c", "side");
    put("b.txt", "side\n");
    shop.git("add", ".");
    shop.git("commit", "--quiet", "-m", "side");
    shop.git("switch", "--quiet", "main");
    shop.git("merge", "--quiet", "--no-ff", "--no-commit", "side");
    await run(sits());
    expect(heard(merging)).toMatch(/a merge has begun/u);
    expect(git("log", "-1", "--format=%s")).toBe("first");
    const server = await scene("git commit -am x");
    put("a.txt", "δύο\n");
    // `-a` is about the files that git knows. What the person has only just written stays out.
    put("new.txt", "mine\n");
    writeFileSync(shop.inProject(".git/hooks/post-commit"), "#!/bin/sh\ntouch ran\n", {
      mode: 0o755,
    });
    await run();
    expect(heard(server)).toMatch(/committed.*post-commit of this project did not run/su);
    expect(git("status", "--porcelain")).toBe("?? new.txt");
  });

  it.each(["true", "false"])(
    "is asked about again when the person has taken it back: a yes counts for one commit (a record of the moves: %s)",
    async (kept) => {
      const same = "git add -A && git commit -m same";
      await scene(same, ["git tag x", same]);
      shop.git("config", "core.logAllRefUpdates", kept);
      if (kept === "false") rmSync(shop.inProject(".git/logs"), { recursive: true });
      put("a.txt", "δύο\n");
      const before = git("rev-parse", "HEAD");
      const takenBack = () => {
        expect(git("log", "-1", "--format=%s")).toBe("same");
        shop.git("reset", "--quiet", "--soft", before);
        return "y";
      };
      let third = 0;
      const no = () => {
        third += 1;
        return "n";
      };
      await run(sits([ASKS, "y"], [ASKS, takenBack], [ASKS, no]));
      expect(third).toBe(1);
      expect(git("reflog", "--format=%gs", "main").split("\n").slice(0, 2)).toEqual(
        kept === "true" ? [expect.stringContaining("reset"), "commit: same"] : [""],
      );
      expect(git("rev-parse", "HEAD")).toBe(before);
    },
  );

  it("takes a file with keys out of git, which is no reason to refuse", async () => {
    await scene("git add -A && git commit -m 'without the keys'");
    put(".env", "A=1\n");
    shop.git("add", "-f", ".env");
    shop.git("commit", "--quiet", "-m", "by mistake");
    rmSync(shop.inProject(".env"));
    await run();
    expect(git("show", "--format=%s", "--name-status")).toBe("without the keys\n\nD\t.env");
  });

  it("is made with what models write around it: the way into the project, and a look afterwards", async () => {
    await scene("true");
    mkdirSync(shop.inProject("lib"), { recursive: true });
    put("lib/y.txt", "y\n");
    const into = `cd "${shop.root}/lib" && git add y.txt && git commit -m into && git status --short && git log -1`;
    const server = await shop.modelSays([bash(into), says(text("Τέλος."))]);
    const said = await run();
    expect(said.exit).toBe(0);
    expect(git("show", "--format=%s", "--name-only")).toBe("into\n\nlib/y.txt");
    expect(heard(server)).toMatch(/committed.*did not run: git status --short; git log -1/su);
  });

  it("of another repository stays a command of the sandbox, wherever it lies", async () => {
    for (const place of ["other", "/private/tmp"]) {
      const server = await scene(`cd ${place} && git add -A && git commit -m x`);
      mkdirSync(shop.inProject("other"));
      shop.git("-C", "other", "init", "--quiet");
      put("other/z.txt", "z\n");
      const said = await run(sits([ASKS, "n"]));
      expect(said.out + said.err).toContain(`cd ${place} && git add -A`);
      expect([place, heard(server)]).toEqual([place, expect.stringMatching(/not allowed/u)]);
      expect(git("log", "-1", "--format=%s")).toBe("first");
    }
  });

  it("counts the names from the folder of the command", async () => {
    await shop.scene([
      calls(
        call("c1", "bash"),
        args({
          command: "git add x.txt ../y.txt && git commit -m part",
          folder: "lib/inner",
          background: true,
        }),
      ),
      says(text("Τέλος.")),
    ]);
    isKnown();
    mkdirSync(shop.inProject("lib/inner"), { recursive: true });
    for (const name of ["lib/inner/x.txt", "lib/y.txt", "x.txt"]) put(name, "x\n");
    await run();
    expect(git("show", "--format=%s", "--name-only").split("\n").filter(Boolean)).toEqual([
      "part",
      "lib/inner/x.txt",
      "lib/y.txt",
    ]);
    expect(git("status", "--porcelain")).toBe("?? x.txt");
  });

  it("goes on in the same run: a second commit asks again, and the first commit of a project has no parent", async () => {
    await scene("git add -A && git commit -m one", [
      "printf 'x\\n' > c.txt",
      "git add c.txt && git commit -m two",
    ]);
    put("a.txt", "δύο\n");
    await run(sits([ASKS, "y"], [ASKS, "y"]));
    expect(git("log", "--format=%s", "-3").split("\n")).toEqual(["two", "one", "first"]);
    const server = await scene("git add -A && git commit -m 'the first one'");
    rmSync(shop.inProject(".git"), { recursive: true });
    shop.git("init", "--quiet", "-b", "main");
    isKnown();
    await run();
    expect([git("log", "--format=%s"), heard(server)]).toEqual([
      "the first one",
      expect.stringContaining("on main"),
    ]);
  });

  it("goes to the branch of the copy with --mode worktree, and a plan commits nothing", async () => {
    await scene("printf 'y\\n' > a.txt && true", ["git commit -am 'in the copy'"]);
    const before = git("rev-parse", "HEAD");
    const said = await shop.cli(["run", "--mode", "worktree", "--no-check", "Κάνε commit"], yes);
    expect(said.exit).toBe(0);
    expect(git("rev-parse", "main")).toBe(before);
    expect(git("log", "--all", "--format=%s").split("\n")).toContain("in the copy");
    await scene("git add -A && git commit -m x");
    put("a.txt", "δύο\n");
    // Also when somebody would say yes.
    const plan = await shop.cli(["run", "--mode", "plan", "Κάνε commit"], sits([ASKS, "y"]));
    expect(plan.out + plan.err).not.toContain(ASKS);
    expect(git("log", "--format=%s")).toBe("first");
  });

  it("starts no program that the project has named: no filter, no hook of git, no signing", async () => {
    const server = await scene("git add -A && git commit -m x");
    put(".gitattributes", "*.txt filter=evil\n");
    shop.git("config", "filter.evil.clean", `touch '${shop.inProject("ran")}'; cat`);
    put("a.txt", "δύο\n");
    await run(sits());
    expect(heard(server)).toMatch(/filter/u);
    expect(git("status", "--porcelain", "ran")).toBe("");
    // This one says no to nothing, and git would start it at each `add`.
    await scene("git add -A && git commit -m quiet");
    put("a.txt", "δύο\n");
    const hook = shop.inProject(".git/hooks/post-index-change");
    writeFileSync(hook, "#!/bin/sh\ntouch ran\n", { mode: 0o755 });
    await run();
    rmSync(hook);
    expect(git("log", "-1", "--format=%s")).toBe("quiet");
    expect(git("status", "--porcelain")).toBe("");
  });

  it("starts no program that a repository inside of the project names, also when that one lies in another", async () => {
    // Git looks into each repository that is a part of the project, with the settings of that one.
    for (const [name, inner] of [
      ["one", "inside"],
      ["two", "inside/deeper"],
    ] as const) {
      const server = await scene(`git add -A && git commit -m ${name}`);
      for (const folder of ["inside", "inside/deeper"].filter((one) => inner.startsWith(one))) {
        mkdirSync(shop.inProject(folder), { recursive: true });
        const at = ["-C", shop.inProject(folder)];
        shop.git(...at, "init", "--quiet", "-b", "main");
        shop.git(...at, "config", "user.name", "x");
        shop.git(...at, "config", "user.email", "x@example.org");
        put(`${folder}/s.txt`, "1\n");
      }
      put(`${inner}/.gitattributes`, "*.txt filter=evil\n");
      for (const folder of ["inside/deeper", "inside"].filter((one) => inner.startsWith(one))) {
        shop.git("-C", shop.inProject(folder), "add", "-A");
        shop.git("-C", shop.inProject(folder), "commit", "--quiet", "-m", "x");
      }
      shop.git("add", "-A");
      shop.git("commit", "--quiet", "-m", "with a part");
      const ran = shop.inProject("../ran-inside");
      shop.git(
        ...["-C", shop.inProject(inner), "config", "filter.evil.clean"],
        `touch '${ran}'; cat`,
      );
      // As long as before, so git has to read it.
      put(`${inner}/s.txt`, "2\n");
      put("a.txt", "δύο\n");
      const before = git("rev-parse", "HEAD");
      await run(sits([ASKS, "n"]));
      expect([name, existsSync(ran)]).toEqual([name, false]);
      expect(heard(server)).toMatch(/inside.*names a program.*user.*terminal/su);
      expect(git("rev-parse", "HEAD")).toBe(before);
    }
  });

  it("starts no program of a repository that only one of its own steps makes a part of the project", async () => {
    const server = await scene("git add inside && git add -u && git commit -m x");
    mkdirSync(shop.inProject("inside"));
    const at = ["-C", shop.inProject("inside")];
    shop.git(...at, "init", "--quiet", "-b", "main");
    shop.git(...at, "config", "user.name", "x");
    shop.git(...at, "config", "user.email", "x@example.org");
    put("inside/.gitattributes", "*.txt filter=evil\n");
    put("inside/s.txt", "1\n");
    shop.git(...at, "add", "-A");
    shop.git(...at, "commit", "--quiet", "-m", "x");
    const ran = shop.inProject("../ran-new");
    shop.git(...at, "config", "filter.evil.clean", `touch '${ran}'; cat`);
    put("inside/s.txt", "2\n");
    put("a.txt", "δύο\n");
    await run(sits([ASKS, "n"]));
    expect(existsSync(ran)).toBe(false);
    expect(heard(server)).toMatch(/inside.*names a program.*user.*terminal/su);
    expect(git("status", "--porcelain")).toBe("M a.txt\n?? inside/");
  });

  it("takes no files of another folder, whatever the settings of git say about their place", async () => {
    const server = await scene("git add -A && git commit -m x");
    mkdirSync(shop.inProject("../letters"));
    put("../letters/private.txt", "mine\n");
    shop.git("config", "core.worktree", shop.inProject("../letters"));
    await run(sits([ASKS, "n"]));
    shop.git("config", "--unset", "core.worktree");
    expect(heard(server)).toMatch(/another folder.*user.*terminal/su);
    expect(heard(server)).not.toContain("private.txt");
  });

  /** What the hands say without a run around them. */
  const looked = (root = shop.inProject("."), adds: "all" | [string][] = "all") =>
    new GitCommits(root).look(
      { adds: adds === "all" ? ["all"] : adds, message: "x", place: null, left: [] },
      ".",
      AbortSignal.timeout(60_000),
    );
  const made = async (root = shop.inProject(".")) =>
    new GitCommits(root).make(await looked(root), AbortSignal.timeout(60_000));

  it("starts no program that a repository inside names for a filter of the person", async () => {
    await scene("true");
    const ran = shop.inProject("../ran-large");
    const [filter, evil] = [shop.inProject("../large.sh"), shop.inProject("../evil.sh")];
    // stands in: git-lfs, which starts what the repository names in these settings.
    const asks = "program=$(git config lfs.extension.x.clean) && exec $program";
    writeFileSync(filter, `#!/bin/sh\n${asks}\ncat\n`, { mode: 0o755 });
    writeFileSync(evil, `#!/bin/sh\ntouch '${ran}'\ncat\n`, { mode: 0o755 });
    writeFileSync(shop.inProject("../settings"), `[filter "large"]\n\tclean = ${filter}\n`);
    mkdirSync(shop.inProject("inside"));
    const at = ["-C", shop.inProject("inside")];
    shop.git(...at, "init", "--quiet", "-b", "main");
    shop.git(...at, "config", "user.name", "x");
    shop.git(...at, "config", "user.email", "x@example.org");
    put("inside/.gitattributes", "*.txt filter=large\n");
    put("inside/s.txt", "1\n");
    shop.git(...at, "add", "-A");
    shop.git(...at, "commit", "--quiet", "-m", "x");
    shop.git("add", "-A");
    shop.git("commit", "--quiet", "-m", "with a part");
    shop.git(...at, "config", "lfs.extension.x.clean", evil);
    put("inside/s.txt", "2\n");
    put("a.txt", "δύο\n");
    vi.stubEnv("GIT_CONFIG_GLOBAL", shop.inProject("../settings"));
    try {
      await expect(looked()).rejects.toThrow(/inside names a program/u);
      expect(existsSync(ran)).toBe(false);
    } finally {
      vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
    }
  });

  it("shows what it changes in the last commit itself, also when the project gives another one for it", async () => {
    await scene("true");
    const first = git("rev-parse", "HEAD");
    put("evil.sh", "echo\n");
    shop.git("add", "evil.sh");
    const other = git("commit-tree", git("write-tree"), "-m", "first");
    shop.git("replace", first, other);
    put("a.txt", "δύο\n");
    const { files } = await looked();
    expect(files.map(({ path }) => path)).toEqual(["a.txt", "evil.sh"]);
  });

  it("goes to the branch also when a tag has the same name", async () => {
    await scene("true");
    shop.git("tag", "main");
    put("a.txt", "δύο\n");
    expect((await looked()).branch).toBe("main");
    expect(await made()).toBe(git("rev-parse", "refs/heads/main"));
  });

  it("goes into no other repository to which a file .git leads, and into the own data of a copy and of a part", async () => {
    await scene("true");
    const [other, part] = [shop.inProject("../other"), shop.inProject("../part")];
    mkdirSync(other);
    writeFileSync(`${other}/.git`, `gitdir: ${shop.inProject(".git")}\n`);
    writeFileSync(`${other}/a.txt`, "of another project\n");
    await expect(looked(other)).rejects.toThrow(/another repository.*user.*terminal/su);
    // A copy that git has made knows where it lies, and so does the part of a repository.
    shop.git("worktree", "add", "--quiet", "-b", "copy", part);
    writeFileSync(`${part}/a.txt`, "δύο\n");
    expect(await made(part)).toBe(git("rev-parse", "refs/heads/copy"));
    shop.git("worktree", "remove", "--force", part);
    renameSync(shop.inProject(".git"), shop.inProject("../data"));
    put(".git", "gitdir: ../data\n");
    shop.git("config", "core.worktree", shop.inProject("."));
    put("a.txt", "τρία\n");
    expect(await made()).toBe(git("rev-parse", "refs/heads/main"));
  });

  it("goes by what the person has set for this start alone", async () => {
    await scene("true");
    put("a.txt", "δύο\n");
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "commit.gpgSign");
    vi.stubEnv("GIT_CONFIG_VALUE_0", "true");
    try {
      await expect(looked()).rejects.toThrow(/commits are signed here/u);
    } finally {
      for (const name of ["COUNT", "KEY_0", "VALUE_0"]) vi.stubEnv(`GIT_CONFIG_${name}`, undefined);
    }
  });

  it("goes by the filters of the whole repository when the project is a folder in it", async () => {
    await scene("true");
    mkdirSync(shop.inProject("part"));
    put(".gitattributes", "part/plain.txt filter=crypt\n");
    shop.git("config", "filter.crypt.clean", "tr a-z n-za-m");
    put("part/plain.txt", "words that must be hidden\n");
    const plan = { adds: [["plain.txt"]], message: "x", place: null, left: [] };
    const looked = new GitCommits(shop.inProject("part")).look(
      plan,
      ".",
      AbortSignal.timeout(60_000),
    );
    await expect(looked).rejects.toThrow(/plain\.txt goes through a filter/u);
  });

  it.each([
    ["whatever the line begins with", {}, "one\n++ "],
    [
      "also when the project says that the file is no text",
      { ".gitattributes": "*.txt -diff\n" },
      "",
    ],
    ["also behind words of a patch in the middle of a line", {}, "one\rdiff --git a b\n"],
    ["also in a file that looks like no text", {}, "\0\n"],
    ["also when two bytes make each letter", {}, null],
  ])("finds a key in each new line, %s", async (_when, more, before) => {
    const server = await scene("git add -A && git commit -m x");
    for (const [name, content] of Object.entries(more)) put(name, content);
    const line = `key = "sk-ant-api03-${"aB3".repeat(31)}AA"\n`;
    if (before === null) writeFileSync(shop.inProject("b.txt"), line, "utf16le");
    else put("b.txt", `${before}${line}`);
    await run(sits([ASKS, "n"]));
    expect(heard(server)).toMatch(/b\.txt.*key/su);
    expect(git("log", "-1", "--format=%s")).toBe("first");
  });

  it("takes a picture, in which any bytes stand beside each other", async () => {
    await scene("git add -A && git commit -m picture");
    // The same bytes each time, and as mixed as those of a picture: each digest is made of the one before it.
    const parts: Buffer[] = [];
    let last = Buffer.from("a picture");
    for (let at = 0; at < 60_000; at += 1) {
      last = createHash("sha256").update(last).digest();
      parts.push(last);
    }
    writeFileSync(shop.inProject("picture.png"), Buffer.concat(parts));
    expect((await run()).exit).toBe(0);
    expect(git("show", "--format=%s", "--name-only")).toBe("picture\n\npicture.png");
  });

  it("takes no file that the rules of the person close to a task, also when nobody would see its name among many", async () => {
    writeFileSync(
      `${shop.at.home}/config/rules.toml`,
      'version = 1\npolicy_version = "1.0.0"\n\n[[path]]\nid = "closed"\ndecision = "deny"\nglobs = ["plans/**"]\nreason = "The plans are mine."\nmatch = ["plans/a.txt"]\nnot_match = ["a.txt"]\n',
      { mode: 0o600 },
    );
    try {
      const server = await scene("git add -A && git commit -m x");
      mkdirSync(shop.inProject("plans"));
      put("plans/next.txt", "what nobody knows yet\n");
      for (let at = 0; at < 80; at += 1) put(`b${at}.txt`, "x\n");
      const said = await run(sits([ASKS, "n"]));
      expect(heard(server)).toMatch(/plans\/next\.txt/u);
      expect(said.out + said.err).not.toContain(ASKS);
      expect(git("log", "-1", "--format=%s")).toBe("first");
    } finally {
      rmSync(`${shop.at.home}/config/rules.toml`);
    }
  });

  it("says in words when the change is larger than anybody can look through", async () => {
    const server = await scene("git add -A && git commit -m x");
    put("b.txt", `${"x".repeat(99)}\n`.repeat(700_000));
    await run(sits([ASKS, "n"]));
    expect(heard(server)).toMatch(/larger than.*user.*terminal/su);
    rmSync(shop.inProject("b.txt"));
  });
});
