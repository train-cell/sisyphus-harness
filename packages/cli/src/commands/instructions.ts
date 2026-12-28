/** `instructions`: what the files for the AI cost in every request of a project, and what in them helps little (plan §2, §7.2). It changes nothing. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { instructionText, readOwn, readProject, Source } from "@harness/importers";
import { estimate, skillList } from "@harness/tools";
import { oneLine } from "@harness/tools/text";
import { textOf } from "../arguments.ts";
import type { Command } from "../command.ts";
import { EXIT } from "../exit.ts";
import { count, type Look, table } from "../show/look.ts";
import { chooseProject } from "../work/choose.ts";
import { lookAtWords, type WordsFile, type WordsFinding } from "../work/instructions-look.ts";

/** Of each kind so many are shown to a person. `--json` has all of them. */
const MOST_SHOWN = 20;

export const instructions: Command = {
  name: "instructions",
  places: [],
  options: { project: { type: "string", short: "C" } },
  summary:
    "what AGENTS.md, CLAUDE.md and the skills cost in every request, and what in them helps little",
  help: `The files for the AI stand in front of every request, so each word in them costs again and again. This looks at them by rules, without a
model, and changes nothing: what is said twice, orders against each other, files and scripts that are named and not there, and what the
model never sees because it is too much. Whether a rule is good, it cannot know.
  -C, --project DIR   the project (the folder you are in)
The tokens are an estimate on the high side: the server of a model counts them exactly.`,
  async run(invocation) {
    const { given, output, kernel, look } = invocation;
    const { root } = (await chooseProject(invocation, textOf(given, "project"), "")).ref;
    const [project, own] = [await readProject(root), await readOwn(kernel.appHome)];
    const always: WordsFile[] = [
      ...project.instructions.map(({ path, text }) => ({ path, text, isAlways: true })),
      ...own.instructions.map(({ path, text }) => ({
        ...{ path: join(kernel.appHome, path), text, isAlways: true },
      })),
    ];
    // The skills that the person keeps for every project are in no list: they reach a task by their name (`assemble.ts`).
    const listed = project.skills.filter(({ isOnlyByName }) => !isOnlyByName);
    const list = skillList(listed.map(({ name, description }) => ({ name, trigger: description })));
    const bodies: WordsFile[] = [];
    for (const [skills, folder] of [
      [project.skills, root],
      [own.skills, kernel.appHome],
    ] as const) {
      const source = new Source(folder);
      for (const skill of skills) {
        const file = await source.text(`${skill.folder}/SKILL.md`);
        const path = folder === root ? file?.path : join(folder, file?.path ?? "");
        if (file !== null && path !== undefined)
          bodies.push({ path, text: file.text, isAlways: false });
      }
    }
    const findings = [
      ...lookAtWords([...always, ...bodies], {
        has: (path) => existsSync(join(root, path)),
        scripts: scriptsOf(root),
      }),
      ...unseen(instructionText(project.instructions)),
      ...unseen(instructionText(own.instructions), kernel.appHome),
      ...list.leftOut.map((name) => ({
        ...{ kind: "unlisted" as const, path: folderOf(name, listed), line: 1, text: name },
        ...{ other: null, tokens: 0 },
      })),
    ];
    const files = always.map(({ path, text }) => ({
      ...{ path, lines: text.trimEnd().split("\n").length, tokens: estimate(text.trimEnd()) },
    }));
    const skills = { count: listed.length, tokens: list.text === "" ? 0 : estimate(list.text) };
    const tokens = files.reduce((sum, one) => sum + one.tokens, skills.tokens);
    output.result({ root, tokens, files, skills, findings }, () =>
      files.length + skills.count === 0
        ? `No file here speaks to the AI: no AGENTS.md, no CLAUDE.md and no skill.`
        : textOfAll({ files, skills, tokens, findings }, look),
    );
    return EXIT.success;
  },
};

const folderOf = (
  name: string,
  skills: readonly { readonly name: string; readonly folder: string }[],
): string => `${skills.find((one) => one.name === name)?.folder ?? name}/SKILL.md`;

/** What the prompt says itself about a text that did not fit. */
function unseen(prompt: string, home?: string): WordsFinding[] {
  const at = (path: string) => (home === undefined ? path : join(home, path));
  const none = { kind: "unseen" as const, other: null, tokens: 0 };
  const cut = /^\[The rest did not fit: read (.+) from line (\d+)\.\]$/mu.exec(prompt);
  const gone = /^\[Not shown, read them when you need them: (.+)\]$/mu.exec(prompt);
  return [
    ...(cut === null
      ? []
      : [{ ...none, path: at(cut[1] ?? ""), line: Number(cut[2]), text: "the rest of the file" }]),
    ...(gone?.[1]?.split(", ") ?? []).map((path) => ({
      ...{ ...none, path: at(path), line: 1, text: "the whole file" },
    })),
  ];
}

function scriptsOf(root: string): ReadonlySet<string> | null {
  try {
    const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    return new Set(Object.keys(scripts ?? {}));
  } catch {
    // intentionally ignored: without a package.json that can be read nobody can say that a script is not there
    return null;
  }
}

const HEADS: Readonly<Record<WordsFinding["kind"], string>> = {
  twice: "Said twice. One of them can go:",
  against: "Against each other. The model has to guess which one you mean:",
  gone: "Named, and not there:",
  unseen: "Too much: from here on the model does not see it by itself:",
  unlisted:
    "Skills that the list has no room for. The model does not know them until you name one:",
};

interface Shown {
  readonly files: readonly {
    readonly path: string;
    readonly lines: number;
    readonly tokens: number;
  }[];
  readonly skills: { readonly count: number; readonly tokens: number };
  readonly tokens: number;
  readonly findings: readonly WordsFinding[];
}

function textOfAll({ files, skills, tokens, findings }: Shown, look: Look): string {
  const number = (many: number) => many.toLocaleString("en");
  const rows = [
    ...files.map((one) => [oneLine(one.path, 200), count(one.lines, "line"), number(one.tokens)]),
    ...(skills.count === 0
      ? []
      : [["the list of the skills", count(skills.count, "skill"), number(skills.tokens)]]),
    ["together", "", number(tokens)],
  ];
  const parts = Object.entries(HEADS).flatMap(([kind, head]) => {
    const of = findings.filter((one) => one.kind === kind);
    if (of.length === 0) return [];
    const more = of.length - MOST_SHOWN;
    return [
      "",
      look.strong(head),
      ...of.slice(0, MOST_SHOWN).flatMap((one) => linesOf(one)),
      ...(more > 0 ? [`  and ${more} more: --json has all of them`] : []),
    ];
  });
  const saved = findings.reduce((sum, one) => sum + one.tokens, 0);
  return [
    look.strong("In front of every request, in tokens (an estimate, on the high side):"),
    table(rows, look.width),
    ...(parts.length === 0 ? ["", "Nothing in them stands out."] : parts),
    ...(saved === 0
      ? []
      : ["", `Without what is said twice each request has ${number(saved)} tokens less.`]),
  ].join("\n");
}

function linesOf({ kind, path, line, text, other }: WordsFinding): string[] {
  const place = (one: { readonly path: string; readonly line: number }) =>
    `${oneLine(one.path, 200)}:${one.line}`;
  if (other === null) return [`  ${place({ path, line })}  ${oneLine(text, 200)}`];
  if (kind === "twice")
    return [`  ${place({ path, line })} and ${place(other)}  ${oneLine(text, 200)}`];
  return [
    `  ${place({ path, line })}  ${oneLine(text, 200)}`,
    `    ${place(other)}  ${oneLine(other.text, 200)}`,
  ];
}
