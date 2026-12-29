/**
 * What `plugin get` brings from an address of the net (plan §12, §16.5): the files of one commit and nothing else. The place is a repository on the
 * disk of the test behind the server of git itself (`GitPlace`), and git here is the real one.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  addressIn,
  type Fetched,
  fetched,
  isTagOrCommit,
  type Limits,
  type NotFetched,
  newestAt,
} from "../../src/plugins/fetch.ts";
import { GitPlace } from "../support/git-place.ts";

let place: GitPlace;
beforeAll(async () => {
  place = await GitPlace.open();
});
afterAll(() => place.close());
afterEach(() => {
  place.instead = () => false;
  place.asked.length = 0;
});

const never = new AbortController().signal;
const SMALL: Limits = { bytes: 1 << 20, files: 50, ms: 60_000 };
const here = () => addressIn(place.address) ?? expect.unreachable("it is an address");
const get = (at: string | null = null, limits = SMALL, signal = never) =>
  fetched(here(), { at, company: { ca: [place.cert] }, signal, limits });
const whyNot = (wish: Promise<unknown>) =>
  wish.then(
    (came) => {
      (came as Partial<Fetched>).remove?.();
      return "it came";
    },
    (error: NotFetched) => error.why ?? String(error),
  );
/** Nothing of a try stays on the disk. */
const left = () =>
  readdirSync(tmpdir()).filter((name) => name.startsWith(`plugin-get-${process.pid}-`));

/** With it a name before a host looks like a mail address, and no file here has one. */
const AT = "@";

describe("an address", () => {
  it.each([
    ["https://git.example/owner/hub", "git.example"],
    ["https://git.example:8443/~owner/hub.git", "git.example"],
    [`ssh://git${AT}git.example:22/owner/hub.git`, "git.example"],
    [`git${AT}git.example:owner/hub.git`, "git.example"],
    ["git.example:owner/hub", "git.example"],
  ])("is taken: %s", (text, host) => {
    expect(addressIn(text)).toEqual({ text, host });
  });

  it.each([
    ["without a lock on the way", "http://git.example/hub"],
    ["of git without any proof of who answers", "git://git.example/hub"],
    ["that lets git start a program", "ext::sh -c touch% /tmp/x"],
    ["that is a folder of this computer", "file:///tmp/hub"],
    ["with a password in it", `https://me:word${AT}git.example/hub`],
    ["with a name in it, which git would ask a password for", `https://me${AT}git.example/hub`],
    ["whose host would be an option of ssh", "ssh://-oProxyCommand=touch/hub"],
    ["whose user would be one", `-oProxyCommand=touch${AT}git.example:hub`],
    ["with a blank", "https://git.example/a hub"],
    ["with a line end", "https://git.example/hub\nhttps://other.example"],
    ["with a sign that nobody sees", "https://git.example/hub\u200b"],
    ["whose letters only look like others", "https://gιt.example/hub"],
    ["with a question in it", "https://git.example/hub?token=x"],
    ["that is a disk of Windows", "C:/hub"],
    ["that is longer than the store can write down", `https://git.example/${"a".repeat(300)}`],
    ["that is a name", "hub"],
  ])("is not taken: one %s", (_what, text) => {
    expect(addressIn(text)).toBeNull();
  });

  it("has a tag or a whole commit beside it", () => {
    for (const good of ["v1.2.0", "release/2026", "a".repeat(40), "0".repeat(64)])
      expect(isTagOrCommit(good), good).toBe(true);
    for (const bad of ["", "-f", "a..b", "x:refs/heads/main", "v1 2", "a/", "v\u202e1"])
      expect(isTagOrCommit(bad), bad).toBe(false);
  });
});

describe("what comes", () => {
  let found: Fetched | undefined;
  afterEach(() => found?.remove());

  it("is the files of the newest commit, with their bytes, and no store of git", async () => {
    place.holds({ "a.txt": "old\n" });
    const commit = place.holds({
      "a.txt": "νέο\r\n",
      "b/run.sh": "#!/bin/sh\n",
      "b/λ.bin": new Uint8Array([0, 10, 255]),
      "same.txt": "νέο\r\n",
      "empty.txt": "",
    });
    found = await get();
    expect([found.commit, found.files, found.others]).toEqual([commit, 5, []]);
    expect(readFileSync(join(found.folder, "a.txt"), "utf8")).toBe("νέο\r\n");
    expect(readFileSync(join(found.folder, "same.txt"), "utf8")).toBe("νέο\r\n");
    expect([...readFileSync(join(found.folder, "b/λ.bin"))]).toEqual([0, 10, 255]);
    expect(readFileSync(join(found.folder, "empty.txt"))).toHaveLength(0);
    expect(lstatSync(join(found.folder, "b/run.sh")).mode & 0o777).toBe(0o755);
    expect(lstatSync(join(found.folder, "a.txt")).mode & 0o777).toBe(0o644);
    expect(readdirSync(found.folder).toSorted()).toEqual(["a.txt", "b", "empty.txt", "same.txt"]);
    // The room around it is for nobody else, and nothing of git is left in it.
    const room = join(found.folder, "..");
    expect(lstatSync(room).mode & 0o777).toBe(0o700);
    expect(readdirSync(room)).not.toContain("git");
    found.remove();
    expect(left()).toEqual([]);
  });

  it("is what a tag or a commit stands for, also when the place has gone on", async () => {
    const first = place.holds({ "a.txt": "one\n" }, "v1");
    place.holds({ "a.txt": "two\n" });
    for (const at of ["v1", first]) {
      found = await get(at);
      expect([found.commit, readFileSync(join(found.folder, "a.txt"), "utf8")]).toEqual([
        first,
        "one\n",
      ]);
      found.remove();
    }
    expect(await whyNot(get("v9"))).toBe("no_such");
    expect(await whyNot(get("1".repeat(40)))).toBe("no_such");
    expect(left()).toEqual([]);
  });

  it("does nothing that the person has set for git: no other address, no helper with a password, no hook", async () => {
    const home = mkdtempSync(join(tmpdir(), "home-of-"));
    const ran = join(home, "ran");
    writeFileSync(
      join(home, ".gitconfig"),
      [
        `[url "https://elsewhere.example/"]\n\tinsteadOf = https://${place.host}/`,
        `[credential]\n\thelper = "!touch ${ran}; echo password=x"`,
        `[core]\n\tfsmonitor = "touch ${ran}"\n\thooksPath = ${home}`,
      ].join("\n"),
    );
    writeFileSync(join(home, "reference-transaction"), `#!/bin/sh\ntouch ${ran}\n`, {
      mode: 0o755,
    });
    // curl looks for a password in this one by itself, for this host or for every host.
    writeFileSync(join(home, ".netrc"), "default login me password word\n", { mode: 0o600 });
    const named: unknown[] = [];
    // Before the settings are there, because the place of the test works with git too.
    place.holds({ "a.txt": "x\n" });
    const before = { HOME: process.env.HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL };
    process.env.HOME = home;
    process.env.GIT_CONFIG_GLOBAL = join(home, ".gitconfig");
    try {
      found = await get();
      expect(readFileSync(join(found.folder, "a.txt"), "utf8")).toBe("x\n");
      place.instead = (request, response) => {
        named.push(request.headers.authorization);
        response.writeHead(401, { "www-authenticate": 'Basic realm="x"' }).end();
        return true;
      };
      expect(await whyNot(get())).toBe("wants_password");
      expect(named.length).toBeGreaterThan(0);
      expect(named.filter((one) => one !== undefined)).toEqual([]);
      expect(existsSync(ran)).toBe(false);
    } finally {
      for (const [name, value] of Object.entries(before))
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      rmSync(home, { recursive: true });
    }
  });

  it("has nothing of the repositories that it points to, and says which they are", async () => {
    place.holds({ "a.txt": "x\n", ".gitmodules": "" });
    const commit = place.git("rev-parse", "HEAD");
    writeFileSync(
      join(place.work, ".gitmodules"),
      `[submodule "other"]\n\tpath = other\n\turl = https://${place.host}/other/.git\n`,
    );
    mkdirSync(join(place.work, "other"));
    place.git("update-index", "--add", "--cacheinfo", `160000,${commit},other`);
    place.git("add", ".gitmodules");
    place.git("commit", "--quiet", "--message", "points");
    found = await get();
    expect(found.others).toEqual(["other"]);
    expect(readdirSync(join(found.folder, "other"))).toEqual([]);
    expect(place.asked.filter((line) => line.includes("/other/"))).toEqual([]);
    place.git("rm", "--quiet", "--cached", "other");
  });

  it("writes a link as a link, after everything else, so that no file goes through it", async () => {
    place.holds({ "z/file.txt": "x\n" });
    symlinkSync(tmpdir(), join(place.work, "a-link"));
    place.commit();
    found = await get();
    expect(readlinkSync(join(found.folder, "a-link"))).toBe(tmpdir());
    expect(readFileSync(join(found.folder, "z/file.txt"), "utf8")).toBe("x\n");
  });
});

describe("what is not taken", () => {
  it("another address that the first one names, because the yes was for that one", async () => {
    place.holds({ "a.txt": "x\n" });
    place.instead = (request, response) => {
      if (!request.url?.startsWith("/moved/")) return false;
      response
        .writeHead(301, {
          location: `https://${place.host}/hub/.git/info/refs?${request.url.split("?")[1]}`,
        })
        .end();
      return true;
    };
    const moved = addressIn(`https://${place.host}/moved/hub.git`);
    if (moved === null) return expect.unreachable("it is an address");
    const options = { at: null, company: { ca: [place.cert] }, signal: never, limits: SMALL };
    expect(await whyNot(fetched(moved, options))).toBe("moved");
    expect(place.asked.filter((line) => line.includes("/hub/"))).toEqual([]);
  });

  it("a place whose certificate nobody knows", async () => {
    const options = { at: null, company: {}, signal: never, limits: SMALL };
    expect(await whyNot(fetched(here(), options))).toBe("said_no");
  });

  it("more bytes, more files or more time than a place with plugins needs", async () => {
    // It packs well: what comes is small, and what lies in it is not.
    place.holds({ "zeros.txt": "0".repeat(2 << 20) });
    expect(await whyNot(get())).toBe("too_much");
    const noise = Array.from({ length: 1 << 17 }, () => Math.random().toString(36)).join("");
    place.holds({ "noise.txt": noise.slice(0, 1_500_000) });
    expect(await whyNot(get())).toBe("too_much");
    place.holds(Object.fromEntries(Array.from({ length: 51 }, (_, at) => [`f${at}`, `${at}`])));
    expect(await whyNot(get())).toBe("too_much");
    place.instead = () => true;
    const begun = Date.now();
    expect(await whyNot(get(null, { ...SMALL, ms: 700 }))).toBe("too_long");
    expect(Date.now() - begun).toBeLessThan(10_000);
    expect(left()).toEqual([]);
  });

  it("a history that is longer than the files, before all of it is here", async () => {
    place.holds({ "a.txt": "x\n" });
    const noise = Array.from({ length: 1 << 18 }, () => Math.random().toString(36)).join("\n");
    writeFileSync(join(place.work, "..", "words"), noise);
    place.git("commit", "--quiet", "--allow-empty", "-F", "../words");
    expect(await whyNot(get())).toBe("too_much");
    expect(left()).toEqual([]);
  });

  it("a file through a link whose name is the same as its folder on this disk", async () => {
    const outside = mkdtempSync(join(tmpdir(), "git-place-outside-"));
    try {
      place.holds({ "a/file.txt": "from the net\n" });
      const files = place.git("rev-parse", "HEAD:a");
      symlinkSync(outside, join(place.work, "A-link"));
      place.commit();
      const link = place.git("rev-parse", "HEAD:A-link");
      const odd = place.odd([`120000 blob ${link}\tA`, `040000 tree ${files}\ta`]);
      place.git("update-ref", "refs/heads/main", odd);
      const isOne = existsSync(place.work.toUpperCase());
      expect(await whyNot(get())).toBe(isOne ? "wrong_names" : "it came");
      expect(readdirSync(outside)).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("a link through a link whose name is the same as its folder on this disk", async () => {
    const outside = mkdtempSync(join(tmpdir(), "git-place-outside-"));
    try {
      place.holds({ "a.txt": "x\n" });
      mkdirSync(join(place.work, "a"));
      symlinkSync("/bin/sh", join(place.work, "a", "cat"));
      symlinkSync(outside, join(place.work, "A-link"));
      place.commit();
      // In this folder is nothing but a link, so no file has made it before the other link comes.
      const inside = place.git("rev-parse", "HEAD:a");
      const link = place.git("rev-parse", "HEAD:A-link");
      const odd = place.odd([`120000 blob ${link}\tA`, `040000 tree ${inside}\ta`]);
      place.git("update-ref", "refs/heads/main", odd);
      const isOne = existsSync(place.work.toUpperCase());
      const end = await whyNot(get());
      expect(readdirSync(outside)).toEqual([]);
      expect(end).toBe(isOne ? "wrong_names" : "it came");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("two files whose names are one on this disk, or a name that leads out", async () => {
    place.holds({ "a.txt": "x\n" });
    const blob = place.git("rev-parse", "HEAD:a.txt");
    const goesTo = (...lines: string[]) =>
      place.git("update-ref", "refs/heads/main", place.odd(lines));
    goesTo(`100644 blob ${blob}\tA`, `100644 blob ${blob}\ta`);
    const isOne = existsSync(place.work.toUpperCase());
    expect(await whyNot(get())).toBe(isOne ? "wrong_names" : "it came");
    const tree = place.git("rev-parse", "HEAD^{tree}");
    for (const name of ["..", ".git", ".GIT"]) {
      goesTo(`040000 tree ${tree}\t${name}`);
      expect(await whyNot(get()), name).toMatch(/^(?:said_no|wrong_names)$/);
    }
    expect(left()).toEqual([]);
  });

  it("ends at once when the person ends the command", async () => {
    place.instead = () => true;
    const stop = new AbortController();
    const wish = get(null, SMALL, stop.signal);
    setTimeout(() => stop.abort(new Error("ctrl-c")), 200);
    await expect(wish).rejects.toThrow("ctrl-c");
    expect(left()).toEqual([]);
  });
});

it("ssh hands nothing on to the place: no agent with the keys, no screen, no port", async () => {
  const folder = mkdtempSync(join(tmpdir(), "ssh-of-"));
  const before = process.env.PATH;
  try {
    writeFileSync(join(folder, "ssh"), `#!/bin/sh\necho "$@" >> ${folder}/words\nexit 255\n`, {
      mode: 0o755,
    });
    process.env.PATH = `${folder}:${before}`;
    const there = addressIn("ssh://git.example/hub.git");
    if (there === null) return expect.unreachable("it is an address");
    await whyNot(newestAt(there, { company: {}, signal: never }));
    const words = readFileSync(join(folder, "words"), "utf8");
    for (const one of ["ForwardAgent=no", "ForwardX11=no", "ClearAllForwardings=yes"])
      expect(words).toContain(`-o ${one}`);
  } finally {
    process.env.PATH = before;
    rmSync(folder, { recursive: true });
  }
});

it("knows the newest commit of a place without any of its files", async () => {
  const commit = place.holds({ "a.txt": "x\n" });
  const options = { company: { ca: [place.cert] }, signal: never };
  expect(await newestAt(here(), options)).toBe(commit);
  expect(place.asked.join("\n")).not.toContain("fetch");
});
