/** `ci-file`: both files are read as YAML, and their script really runs in a shell. Only the network and the installed program are played. */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BRAND } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cli } from "./support/terminal.ts";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../../..");
const RELEASE = "https://files.example.org/release";
const SUMS = "a".repeat(64);
const asked = (sums = SUMS) => [
  ...["--release", RELEASE, "--sums", sums, "--model", "openai/gpt-x"],
  ...["--price", "2,0.5,8", "--max-cost", "0.50"],
];

let folder: string;
beforeAll(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "ci-file-")));
});
afterAll(() => rmSync(folder, { recursive: true }));

const fileOf = async (place: string, sums?: string): Promise<string> => {
  const said = await cli(["ci-file", place, ...asked(sums)], {
    env: { APP_HOME: join(folder, "home") },
  });
  expect(said.exit, said.err).toBe(0);
  return said.out;
};

interface Job {
  readonly if?: string;
  readonly steps?: { uses?: string; run?: string; env?: Record<string, string>; with?: object }[];
}
/** `on` is the word for true in the YAML that this reader knows. */
const read = (yaml: string) =>
  JSON.parse(
    execFileSync(
      join(ROOT, ".venv/bin/python"),
      ["-c", "import json, sys, yaml; print(json.dumps(yaml.safe_load(sys.stdin)))"],
      { input: yaml, encoding: "utf8" },
    ),
  );

describe("the file for GitHub", () => {
  it("may only read, gets no key for a fork, and names everything of others by its digest", async () => {
    const all = read(await fileOf("github"));
    expect(all.permissions).toEqual({ contents: "read" });
    // `pull_request_target` would give the secrets to the change of a stranger.
    expect(all.true).toEqual({ pull_request: null });
    const jobs = Object.values(all.jobs) as Job[];
    expect(jobs).toHaveLength(1);
    const [{ steps = [], ...job } = {}] = jobs;
    expect(job).not.toHaveProperty("permissions");
    expect(job.if).toBe("github.event.pull_request.head.repo.full_name == github.repository");
    for (const { uses } of steps.filter((one) => one.uses !== undefined))
      expect(uses).toMatch(/^[\w/-]+@[0-9a-f]{40}$/u);
    expect(steps[0]?.with).toMatchObject({ "persist-credentials": false });
    const last = steps.at(-1);
    // What others can name, such as a branch, reaches the shell only as a variable.
    expect(last?.run).not.toContain("${{");
    expect(last?.env).toMatchObject({ SUMS, RELEASE });
    expect(last?.env?.KEY).toMatch(/^\$\{\{ secrets\.HARNESS_MODEL_KEY \}\}$/u);
  });

  it("uses the same versions as this project itself", async () => {
    const own = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    const used = (await fileOf("github")).match(/uses: (.+)/gu) ?? [];
    expect(used).toHaveLength(3);
    for (const one of used) expect(own).toContain(one);
  });
});

describe("the file for GitLab", () => {
  it("runs only for a merge request of the project itself, and names no key", async () => {
    const all = read(await fileOf("gitlab"));
    expect(Object.keys(all)).toEqual(["second-look"]);
    const job = all["second-look"];
    expect(job.rules).toEqual([
      {
        if: '$CI_PIPELINE_SOURCE == "merge_request_event" && $CI_MERGE_REQUEST_SOURCE_PROJECT_ID == $CI_PROJECT_ID',
      },
    ]);
    expect(Object.keys(job.variables)).not.toContain("KEY");
    expect(JSON.stringify(job)).not.toContain("CI_JOB_TOKEN");
  });
});

describe("the script of both files", () => {
  const put = (path: string, content: string, mode = 0o755) => {
    writeFileSync(path, content);
    chmodSync(path, mode);
  };

  /** A release on a disk. Its installer puts a program there that writes down how it was called. */
  function released(name: string) {
    const at = join(folder, name);
    const [release, bin, project] = ["release", "bin", "project"].map((one) => join(at, one)) as [
      string,
      string,
      string,
    ];
    for (const one of [release, bin, project]) mkdirSync(one, { recursive: true });
    const log = join(at, "log");
    const program = [
      "#!/bin/bash",
      `echo "$(pwd -P)|$*" >> "${log}"`,
      `if [ "$1 $2" = "key set" ]; then echo "typed|$(cat)" >> "${log}"; fi`,
      `if [ "$1" = check-changes ]; then echo "key in the environment|\${KEY:-none}" >> "${log}"; cp "$APP_HOME/config/limits.json" "${at}/limits.json"; echo "::warning::said by a model"; exit 1; fi`,
    ].join("\n");
    const archive = `${BRAND.command}-1.0.0-macos-arm64.tar.gz`;
    put(join(release, archive), program);
    put(
      join(release, "installer.py"),
      [
        "import pathlib, shutil, sys",
        "given = dict(zip(sys.argv[2::2], sys.argv[3::2]))",
        "to = pathlib.Path(given['--place'], 'current', 'bin')",
        "to.mkdir(parents=True)",
        `shutil.copy(given['--archive'], to / '${BRAND.command}')`,
        `(to / '${BRAND.command}').chmod(0o755)`,
      ].join("\n"),
    );
    const digest = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
    const list = [archive, "installer.py"].map((one) => `${digest(join(release, one))}  ${one}`);
    put(join(release, "SHA256SUMS"), `${list.join("\n")}\n`, 0o644);
    // stands in: the network, which this test does not have. It gives the file of the release that is asked for.
    put(
      join(bin, "curl"),
      `#!/bin/bash\nwhile [ $# -gt 1 ]; do [ "$1" = --output ] && to="$2"; shift; done\ncp "${release}/\${1#${RELEASE}/}" "$to"\n`,
    );
    return { release, bin, project, log, at, sums: digest(join(release, "SHA256SUMS")) };
  }

  const scriptOf = (place: string, yaml: string) => {
    const all = read(yaml);
    if (place === "gitlab") {
      const job = all["second-look"];
      return { script: job.script[0] as string, env: job.variables as Record<string, string> };
    }
    const { run = "", env = {} } = (Object.values(all.jobs) as Job[])[0]?.steps?.at(-1) ?? {};
    return { script: run, env };
  };

  const runs = (place: string, yaml: string, made: ReturnType<typeof released>) => {
    const { script, env } = scriptOf(place, yaml);
    const theirs = {
      ...{ KEY: "sk-test", BASE: "abc123", PROJECT: made.project },
      ...{ HARNESS_MODEL_KEY: "sk-test", CI_MERGE_REQUEST_DIFF_BASE_SHA: "abc123" },
      ...{ CI_PROJECT_DIR: made.project },
    };
    const done = spawnSync("bash", ["-c", script], {
      env: { ...env, ...theirs, PATH: `${made.bin}:${process.env.PATH}`, TMPDIR: made.at },
      encoding: "utf8",
    });
    const log = readdirSync(made.at).includes("log") ? readFileSync(made.log, "utf8") : "";
    return { done, log: log.trim().split("\n") };
  };

  it.each(["github", "gitlab"])(
    "%s: installs the release, hands the key over through a pipe, looks, and takes the key away again",
    async (place) => {
      const made = released(`good-${place}`);
      const { done, log } = runs(place, await fileOf(place, made.sums), made);
      const calls = log.map((line) => line.slice(line.indexOf("|") + 1));
      expect(calls, done.stderr).toEqual([
        "models add openai gpt-x --price 2,0.5,8",
        "key set openai-key",
        "sk-test",
        "check-changes abc123 --max-cost 0.50",
        "none",
        "key delete openai-key",
      ]);
      expect(log.find((line) => line.includes("check-changes"))).toMatch(`${made.project}|`);
      // What was found makes the job red.
      expect(done.status).toBe(1);
      expect(JSON.parse(readFileSync(join(made.at, "limits.json"), "utf8"))).toEqual({
        day: { max_cost_usd: 0.5 },
      });
      // The kernel takes no settings that others on this computer can write.
      expect(statSync(join(made.at, "limits.json")).mode & 0o77).toBe(0);
      expect(done.stdout + done.stderr).not.toContain("sk-test");
    },
  );

  it("lets no line that a model has written be an order to GitHub, and hears it again at the end", async () => {
    const made = released("deaf");
    const { done } = runs("github", await fileOf("github", made.sums), made);
    const lines = done.stdout.trim().split("\n");
    const [, word = ""] = /^::stop-commands::(\S{16,})$/u.exec(lines[0] ?? "") ?? [];
    expect(word).not.toBe("");
    const [said, again] = [
      lines.indexOf("::warning::said by a model"),
      lines.indexOf(`::${word}::`),
    ];
    expect(said).toBeGreaterThan(0);
    expect(again).toBeGreaterThan(said);
    const next = runs("github", await fileOf("github", made.sums), made).done.stdout;
    expect(next).toContain("::stop-commands::");
    expect(next).not.toContain(word);
    // A list with another digest ends the script before the key is there, and the job is not left deaf then either.
    const early = runs("github", await fileOf("github", "b".repeat(64)), made).done.stdout;
    expect(early).toMatch(/^::stop-commands::(\S+)\n(?:.*\n)*::\1::\n$/u);
  });

  it("starts nothing of a release whose list or whose file is another one", async () => {
    const list = released("other-list");
    const wrong = runs("github", await fileOf("github", "b".repeat(64)), list);
    expect(wrong.done.status).not.toBe(0);
    const changed = released("other-file");
    writeFileSync(join(changed.release, "installer.py"), "raise SystemExit('was started')");
    const other = runs("github", await fileOf("github", changed.sums), changed);
    expect(other.done.status).not.toBe(0);
    expect(other.done.stderr).not.toContain("was started");
    expect([wrong.log, other.log]).toEqual([[""], [""]]);
  });
});

describe("ci-file", () => {
  const refused = async (words: string[]) => {
    const said = await cli(["ci-file", ...words], { env: { APP_HOME: join(folder, "home") } });
    expect([said.exit, said.out]).toEqual([2, ""]);
    return said.err;
  };
  const without = (name: string, value?: string) => {
    const all = asked();
    all.splice(all.indexOf(name), 2, ...(value === undefined ? [] : [name, value]));
    return ["github", ...all];
  };

  it("says what is missing, and lets nothing into the file that a shell would read as more than a word", async () => {
    expect(await refused(["jenkins", ...asked()])).toContain("PLACE is github or gitlab");
    expect(await refused(without("--release"))).toContain("--release is the https address");
    expect(await refused(without("--release", "http://files.example.org"))).toContain("--release");
    expect(await refused(without("--release", 'https://x.org/$(id)"'))).toContain("--release");
    expect(await refused(without("--sums", "abc"))).toContain("shasum -a 256 SHA256SUMS");
    expect(await refused(without("--model", "openai/a b"))).toContain("--model");
    expect(await refused(without("--model", "ollama/a"))).toContain("PROVIDER is one of openai");
    expect(await refused(without("--price", "1,2"))).toContain("--price is IN,CACHED,OUT");
    expect(await refused(without("--max-cost", "1;id"))).toContain("--max-cost");
  });
});
