/** `hub.json`, which a stranger has written: every member is checked, and nobody passes over one that is unknown. */
import { describe, expect, it } from "vitest";
import { readIndex } from "../../src/hub/index-file.ts";
import { OrganError } from "../../src/index.ts";

const ENTRY = {
  folder: "tools/csv",
  id: "csv-tools",
  version: "1.2.0",
  owner: "maker",
  kind: "toolpack",
  rights: [{ permission: "process_exec", scopes: ["entry.mjs"] }],
  license: "MIT",
  pin: "a".repeat(64),
  evidence: { negative_total: 11, negative_refused: 11, positive_accepted: 2, prompt_tokens: 300 },
};
const GONE = { id: "csv-tools", version: "1.1.0", pin: null, why: "Διαγράφει γραμμές." };
const index = (plugins: unknown = [ENTRY], withdrawn: unknown = [GONE], more = {}) =>
  JSON.stringify({
    ...{ format: "plugin_hub/1", plugins, skills: [], profiles: [], withdrawn },
    ...more,
  });
const SKILL = {
  id: "skill.σημειώσεις",
  folder: "skills/notes",
  license: "MIT",
  sha256: "b".repeat(64),
};
const PROFILE = {
  ...{ id: "profile.my-qwen", file: "profiles/my-qwen.json", model_id: "qwen3-coder" },
  ...{ model_version: "0123abcd", sha256: "c".repeat(64) },
};

function refusal(text: string): string {
  try {
    readIndex(text);
    return "read";
  } catch (error) {
    if (error instanceof OrganError) return `${error.code}: ${error.message}`;
    throw error;
  }
}

describe("the index of a hub", () => {
  it("gives what it says, and nothing more", () => {
    expect(readIndex(index())).toEqual({
      ...{ plugins: [ENTRY], skills: [], profiles: [], withdrawn: [GONE] },
    });
    const { skills, profiles } = readIndex(
      index([ENTRY], [], { skills: [SKILL], profiles: [PROFILE] }),
    );
    expect([skills, profiles]).toEqual([[SKILL], [PROFILE]]);
    expect(readIndex(index([{ ...ENTRY, evidence: null }], [])).plugins[0]?.evidence).toBe(null);
  });

  it("refuses a text that is no strict JSON, another format, and each member that is missing, unknown or wrong", () => {
    for (const text of ["", "[]", "{", index().replace("{", '{"format": "x",')])
      expect(refusal(text), text.slice(0, 40)).toMatch(/^ERR_INDEX/);
    expect(refusal(index([], [], { format: "plugin_hub/2" }))).toMatch(/^ERR_INDEX.*format/);
    expect(refusal(index([], [], { run: "x" }))).toMatch(/^ERR_INDEX.*run/);
    for (const name of Object.keys(ENTRY)) {
      const { [name]: _, ...rest } = ENTRY as Record<string, unknown>;
      expect(refusal(index([rest])), name).toMatch(new RegExp(`^ERR_INDEX.*plugin 1.*${name}`));
    }
    for (const [name, value] of [
      ["id", "κακό όνομα"],
      ["version", "1.2"],
      ["owner", ""],
      ["kind", "skill"],
      ["rights", [{ permission: "everything", scopes: ["."] }]],
      ["rights", "all"],
      ["license", 3],
      ["license", "x".repeat(200)],
      ["pin", "a".repeat(63)],
      ["evidence", { ...ENTRY.evidence, negative_total: -1 }],
      ["evidence", { ...ENTRY.evidence, stars: 5 }],
      ["evidence", { negative_total: 1 }],
    ] as const)
      expect(refusal(index([{ ...ENTRY, [name]: value }])), name).toMatch(
        new RegExp(`^ERR_INDEX.*plugin 1.*${name}`),
      );
    expect(refusal(index([{ ...ENTRY, install: "sh install.sh" }]))).toMatch(/install/);
    expect(refusal(index([], [{ ...GONE, why: undefined }]))).toMatch(/withdrawn 1.*why/);
    expect(refusal(index({}, []))).toMatch(/^ERR_INDEX/);
  });

  it("checks a skill and a profile in the same way, and the names that become names of files", () => {
    const [skills, profiles] = [
      (one: object) => index([], [], { skills: [one] }),
      (one: object) => index([], [], { profiles: [one] }),
    ];
    for (const [of, good, what] of [
      [skills, SKILL, "skill 1"],
      [profiles, PROFILE, "profile 1"],
    ] as const) {
      expect(refusal(of(good))).toBe("read");
      expect(refusal(of({ ...good, run: "x" }))).toMatch(new RegExp(`^ERR_INDEX.*${what}.*run`));
      for (const name of Object.keys(good)) {
        const { [name]: _, ...rest } = good as Record<string, unknown>;
        expect(refusal(of(rest)), name).toMatch(new RegExp(`^ERR_INDEX.*${what}.*${name}`));
        // The name of a model may have a slash in it, and becomes no path.
        const wrong = name.startsWith("model_") ? "a\nb" : "../x";
        expect(refusal(of({ ...good, [name]: wrong })), name).toMatch(/^ERR_INDEX/);
      }
      const [first = ""] = good.id.split(".");
      for (const id of [
        `${first}.`,
        `${first}./x`,
        `${first}...`,
        `${first}.a/b`,
        `${first}.-a`,
        "x",
      ])
        expect(refusal(of({ ...good, id })), id).toMatch(/^ERR_INDEX.*id/);
    }
    expect(refusal(profiles({ ...PROFILE, file: "profiles/x.sh" }))).toMatch(/JSON/);
    // One name for a plugin and for a skill would leave open which one is meant.
    const both = index([{ ...ENTRY, id: "skill.notes" }], [], {
      skills: [{ ...SKILL, id: "skill.n0tes" }],
    });
    expect(refusal(both)).toMatch(/^ERR_INDEX.*skill 1.*looks like skill.notes/);
  });

  it("refuses a folder that leads out of the place or into its hidden folders", () => {
    for (const folder of [
      "",
      ".",
      "..",
      "../x",
      "a/../../x",
      "/etc",
      "a//b",
      "a/",
      "./a",
      "a\\b",
      ".git/hooks",
      "a/.hidden",
      "~/x",
      "a\nb",
      "x/".repeat(300),
    ])
      expect(refusal(index([{ ...ENTRY, folder }])), folder).toMatch(/^ERR_INDEX.*folder/);
    expect(refusal(index([{ ...ENTRY, folder: "πρόσθετα/κείμενο" }]))).toBe("read");
  });

  it("refuses two plugins with one name or with two that look the same, and two in one folder", () => {
    const other = (more: object) => ({ ...ENTRY, folder: "b", id: "other", ...more });
    expect(refusal(index([ENTRY, other({})]))).toBe("read");
    for (const id of ["csv-tools", "csv-too1s", "CSV_tools"])
      expect(refusal(index([ENTRY, other({ id })])), id).toMatch(
        /^ERR_INDEX.*plugin 2.*looks like/,
      );
    expect(refusal(index([ENTRY, other({ folder: "Tools/CSV" })]))).toMatch(/^ERR_INDEX.*folder/);
  });

  it("refuses a secret, an address of a person and a sign that nobody sees, also when only its number is written", () => {
    const withWhy = (why: string) => index([], [{ ...GONE, why }]);
    expect(refusal(withWhy(`token = "${"k".repeat(24)}"`))).toMatch(
      /^ERR_SECRET: hub.json: withdrawn 1: why/,
    );
    expect(
      refusal(index([], [], { [`token="${"k".repeat(24)}"`.replaceAll('"', "")]: 1 })),
    ).toMatch(/^ERR_SECRET: hub.json line 1/);
    expect(refusal(withWhy("a\u202eb"))).toMatch(/^ERR_HIDDEN_CHARACTER/);
    const numbered = withWhy("a_b").replace("a_b", "a\\u202eb");
    expect(numbered).not.toContain("\u202e");
    expect(refusal(numbered)).toMatch(/^ERR_HIDDEN_CHARACTER/);
  });

  it("holds 512 plugins and no more, and no text without an end", () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, at) => ({
        ...{ ...ENTRY, folder: `p${at}`, id: `${"abcdefgh"[at % 8]}${"kmnpqrtu"[at >> 6]}${at}` },
      }));
    expect(readIndex(index(many(512))).plugins).toHaveLength(512);
    expect(refusal(index(many(513)))).toMatch(/^ERR_INDEX.*512/);
    expect(refusal(index([], [{ ...GONE, why: "x".repeat(600) }]))).toMatch(/^ERR_INDEX.*why/);
    expect(refusal(" ".repeat(3 << 20))).toMatch(/^ERR_INDEX/);
  });
});
