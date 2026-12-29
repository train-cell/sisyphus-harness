/**
 * Edits by anchors and a real language server over the real kernel (plan §7.5): the code program and the server run in its
 * sandbox. The server is the one of TypeScript, which this repository has for its own checks.
 */
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ALL_OFF } from "../src/settings.ts";
import { closeKernelWorlds, kernelWorld } from "./support/kernel-world.ts";
import { read } from "./support/world.ts";

afterEach(closeKernelWorlds);
const PATIENCE = { timeout: 180_000 };

/** The program itself. `bin/tsc` only looks for it. */
function typescriptServer(): string {
  const mine = createRequire(import.meta.url);
  const own = createRequire(mine.resolve("typescript/package.json"));
  const name = `@typescript/typescript-${process.platform}-${process.arch}`;
  return join(dirname(own.resolve(`${name}/package.json`)), "lib", "tsc");
}

const settings = (root: string) => ({
  trusted: [root],
  servers: [
    {
      language: "typescript",
      argv: [typescriptServer(), "--lsp", "--stdio"],
      tools: [dirname(typescriptServer())],
    },
  ],
});
const code = { format: "anchored", settings } as const;
const TSCONFIG = JSON.stringify({
  compilerOptions: { strict: true, noEmit: true, allowImportingTsExtensions: true, types: [] },
  include: ["src"],
});
const PROJECT = {
  "tsconfig.json": TSCONFIG,
  "src/μετρητής.ts": "export function count(words: string): number {\n  return words.length;\n}\n",
  "src/use.ts":
    'import { count } from "./μετρητής.ts";\n\nexport const total: number = count("καλημέρα");\nexport const old: number = "ήδη λάθος";\n',
};

/** What `read` has shown: the digest, and the anchor of the line with these words. */
function shown(text: string): { digest: string; at: (words: string) => string } {
  const digest = /^digest ([0-9a-f]{12})$/m.exec(text)?.[1] ?? "";
  const lines = text.split("\n").map((line) => line.split("|"));
  return {
    digest,
    at: (words) => lines.find(([, ...rest]) => rest.join("|").includes(words))?.[0] ?? "",
  };
}

describe("the index of the code", () => {
  it(
    "is made in the call that asks for it, and other work of the person does not wait for it",
    PATIENCE,
    async () => {
      const lines = (file: number) =>
        Array.from(
          { length: 120 },
          (_, at) => `export const f${file}_${at} = (n: number) => n + ${at};`,
        );
      const files = Object.fromEntries(
        Array.from({ length: 2_500 }, (_, at) => [`src/m${at}.ts`, `${lines(at).join("\n")}\n`]),
      );
      const { call, begin } = await kernelWorld(
        files,
        {},
        { settings: ALL_OFF, code: { format: "anchored" } },
      );
      await begin();
      const ended: string[] = [];
      const first = async (name: string, done: ReturnType<typeof call>) => {
        const outcome = await done;
        ended.push(name);
        return outcome;
      };
      const [found, said] = await Promise.all([
        first("index", call("code_search", { text: "f2499_119" })),
        first("command", call("bash", { command: "echo ναι" })),
      ]);
      expect(found.text).toContain("src/m2499.ts");
      expect(said.text).toContain("ναι");
      expect(ended).toEqual(["command", "index"]);
    },
  );
});

describe("edits by anchors", () => {
  it(
    "change the file, keep the anchors of the other lines, and refuse a stale one",
    PATIENCE,
    async () => {
      const files = { "a.py": "def one():\n    return 1\n\n\ndef two():\n    return 2\n" };
      const { call, root } = await kernelWorld(files, {}, { code: { format: "anchored" } });
      const first = shown((await call("read", { path: "a.py" })).text);
      expect(first.at("return 2")).toMatch(/^[0-9a-hjkmnp-tv-z]{4,}$/);
      const edits = [{ from: first.at("return 1"), text: "    return 'ένα'\n    # τέλος" }];
      const done = await call("edit", { path: "a.py", digest: first.digest, edits });
      expect(done.text).toContain("|    return 'ένα'");
      expect(read(root, "a.py")).toBe(
        "def one():\n    return 'ένα'\n    # τέλος\n\n\ndef two():\n    return 2\n",
      );
      // The anchor of a line that nobody touched is still good, with the digest of the answer.
      const { digest } = shown(done.text);
      const later = [
        { from: first.at("return 2"), text: "" },
        { after: "start", text: "# αρχή" },
      ];
      expect(await call("edit", { path: "a.py", digest, edits: later })).toMatchObject({
        ok: true,
      });
      const now = "# αρχή\ndef one():\n    return 'ένα'\n    # τέλος\n\n\ndef two():\n";
      expect(read(root, "a.py")).toBe(now);
      const stale = { path: "a.py", digest: first.digest, edits: [{ from: "zzzz", text: "x" }] };
      expect((await call("edit", stale)).code).toBe("ERR_STALE_BASE");
      const fresh = shown((await call("read", { path: "a.py" })).text);
      const gone = {
        ...stale,
        digest: fresh.digest,
        edits: [{ from: first.at("return 2"), text: "x" }],
      };
      expect((await call("edit", gone)).code).toBe("ERR_STALE_ANCHOR");
      expect(read(root, "a.py")).toBe(now);
    },
  );
});

describe("the language server of TypeScript", () => {
  it(
    "names only the problems that an edit has made, also in the files that use the changed one",
    PATIENCE,
    async () => {
      const { call, root, code: intel } = await kernelWorld(PROJECT, {}, { code });
      const path = "src/μετρητής.ts";
      const file = shown((await call("read", { path })).text);
      const wrong = [
        { after: "start", text: "// δύο\n// νέες γραμμές" },
        {
          from: file.at("export function"),
          text: "export function count(words: string): string {",
        },
      ];
      const done = await call("edit", { path, digest: file.digest, edits: wrong });
      expect(done.ok).toBe(true);
      expect(done.text).toContain("New problems after this change:");
      expect(done.text).toMatch(/src\/μετρητής\.ts:4:\d+ error \[ts 2322\]/);
      expect(done.text).toMatch(/src\/use\.ts:3:\d+ error \[ts 2322\]/);
      // This one was there before.
      expect(done.text).not.toContain("src/use.ts:4:");
      const now = shown(done.text);
      const right = [
        { from: now.at("export function"), text: "export function count(words: string): number {" },
      ];
      const good = await call("edit", { path, digest: now.digest, edits: right });
      expect(good.text).not.toContain("problems");
      expect(good.text).not.toContain("language server");
      expect([read(root, path).split("\n")[1], intel?.missing()]).toEqual(["// νέες γραμμές", []]);
    },
  );

  it("gives a symbol a new name everywhere, and says who uses it", PATIENCE, async () => {
    const { call, root } = await kernelWorld(PROJECT, {}, { code });
    const load = (name: string, values: object) =>
      call("tool_search", { call: name, arguments: values });
    await call("tool_search", { load: ["find_references", "rename_symbol"] });
    const at = { path: "src/μετρητής.ts", name: "count" };
    const used = await load("find_references", at);
    expect(used.text).toContain('src/use.ts:1 import { count } from "./μετρητής.ts";');
    expect(used.text).toContain('src/use.ts:3 export const total: number = count("καλημέρα");');
    const done = await load("rename_symbol", { ...at, to: "μέτρησε" });
    expect(done).toMatchObject({ ok: true, effect: "done" });
    expect(done.text).toContain(
      "count is μέτρησε now: 3 places in 2 files.\nsrc/use.ts\nsrc/μετρητής.ts",
    );
    expect(read(root, "src/use.ts")).toContain(
      'import { μέτρησε } from "./μετρητής.ts";\n\nexport const total: number = μέτρησε("καλημέρα");',
    );
    expect(read(root, "src/μετρητής.ts")).toContain("export function μέτρησε(words: string)");
  });

  it("sees what a command has changed, and a file that is new", PATIENCE, async () => {
    const { call, root } = await kernelWorld(PROJECT, {}, { code });
    const path = "src/use.ts";
    const first = shown((await call("read", { path })).text);
    const again = [{ after: first.at("export const old"), text: "// τίποτα" }];
    const quiet = await call("edit", { path, digest: first.digest, edits: again });
    expect(quiet.text).not.toContain("problems");
    // Somebody else changes the function that this file uses. The next look sees it, and does not blame the edit.
    writeFileSync(join(root, "src/μετρητής.ts"), "export const count = 5;\n");
    const now = shown(quiet.text);
    const next = [{ from: now.at("τίποτα"), text: "// κάτι" }];
    const calm = await call("edit", { path, digest: now.digest, edits: next });
    expect(calm.text).not.toContain("problems");
    const text = 'import { count } from "./μετρητής.ts";\nexport const more = count("τρία");\n';
    const made = await call("write", { path: "src/νέο.ts", text });
    expect(made.text).toMatch(
      /src\/νέο\.ts:2:\d+ error \[ts 2349\]: This expression is not callable/,
    );
  });

  it("does not start where the owner has not trusted the project", PATIENCE, async () => {
    const strange = { ...code, settings: (root: string) => ({ ...settings(root), trusted: [] }) };
    const { call, code: intel } = await kernelWorld(PROJECT, {}, { code: strange });
    const text = "export const wrong: number = 'x';\n";
    const made = await call("write", { path: "src/νέο.ts", text });
    expect([made.ok, made.text.split("\n").length]).toEqual([true, 1]);
    expect(intel?.missing().map(({ language }) => language)).toEqual(["typescript"]);
    await call("tool_search", { load: ["find_references"] });
    const asked = await call("tool_search", {
      call: "find_references",
      arguments: { path: "src/use.ts", name: "count" },
    });
    expect([asked.code, asked.text.includes("trusts")]).toEqual(["ERR_CODE_SERVER_NONE", true]);
  });
});
