/** `copies`: what the copies of a project get although git does not know it, such as `node_modules` (f-more-2 §2). */
import { basename, dirname } from "node:path";
import { BRAND } from "@harness/protocol";
import { textOf } from "../arguments.ts";
import type { Command } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { inTurn } from "../in-turn.ts";
import { count } from "../show/look.ts";
import { missingIn, placesOf } from "../work/bring.ts";
import { COPIES_FILE, nameIn, readCopies, setCopies } from "../work/copy-names.ts";
import { copiesThere, type Kept } from "../work/leave-copy.ts";
import { projectAt } from "../work/project.ts";

/** The copies that tasks have left, because something is in them. Their removal is a word of the person to git, and never ours. */
function thereText(root: string, there: readonly Kept[]): string[] {
  if (there.length === 0) return [];
  const lines = there.map(({ folder, changed, commits, unseen }) => {
    const parts = [
      ...(changed === 0
        ? []
        : [count(changed, "changed file in no commit", "changed files in no commit")]),
      ...(commits === 0
        ? []
        : [count(commits, "commit that nothing else has", "commits that nothing else has")]),
      ...(unseen ? ["files that git status does not show"] : []),
    ];
    return `  ${basename(folder)}: ${parts.length === 0 ? "nothing of its own" : parts.join(", ")}`;
  });
  return [
    `Copies that are there, in ${dirname(there[0]?.folder ?? root)}:`,
    ...lines,
    `When you need one no more: git worktree remove --force FOLDER, and git branch -D ${BRAND.command}/NAME`,
  ];
}

export const copies: Command = {
  name: "copies",
  places: ["NAME..."],
  options: { remove: { type: "boolean" }, project: { type: "string", short: "C" } },
  summary: "what a copy of a project gets although git does not know it, such as node_modules",
  help: `A task with --mode worktree, the parts of a task and a fork work in copies that begin with a commit. What git leaves out is not in them, and a
run has no network to fetch it. NAME is a folder or a file that each new copy gets from now on. Without a slash it is meant in every folder of
the project, as in .gitignore, and with one it is one place:
  ${BRAND.command} copies node_modules .venv      each copy has its own. What a run changes there changes nothing in the project
  ${BRAND.command} copies                         what the copies of this project get, and which ones are there
  ${BRAND.command} copies --remove node_modules   not any more
Files with the names of keys, such as .env, never go into a copy. It is kept in ${COPIES_FILE} of the folder of the program.
  -C, --project DIR   the project (the folder you are in)`,
  async run({ given, io, output, kernel }) {
    const { root } = (await projectAt(textOf(given, "project") ?? io.cwd, io.env)).ref;
    const named = [...new Set(given.places.map(nameIn))];
    const isRemoved = given.options.remove === true;
    if (isRemoved && named.length === 0) throw new UsageError("--remove needs a NAME");
    if (!isRemoved) {
      const [first] = Object.entries((await placesOf(root, named)).missing);
      if (first !== undefined)
        throw new UsageError(`${first[0]} cannot go into a copy: ${first[1]}`);
    }
    const kept = async () => (await readCopies(kernel.appHome, root, io.env)).names;
    // Read and written in a turn of the file, so that a name that is given meanwhile stays in it.
    const change = async () => {
      const before = await kept();
      const strange = named.find((name) => !before.includes(name));
      if (isRemoved && strange !== undefined)
        throw new UsageError(`the copies of ${root} do not get ${strange}`);
      const next = isRemoved
        ? before.filter((name) => !named.includes(name))
        : [...new Set([...before, ...named])];
      await setCopies(kernel.appHome, root, next, io.env);
      return next;
    };
    const names = named.length === 0 ? await kept() : await inTurn(kernel, COPIES_FILE, change);
    const missing = await missingIn(root, names);
    const there = await copiesThere(root, { appHome: kernel.appHome, env: io.env });
    output.result({ project: root, names, missing, there }, () =>
      [
        names.length === 0
          ? `A copy of ${root} has what its commit has, and nothing else.`
          : `Each new copy of ${root} gets: ${names.join(", ")}`,
        ...missing.map(
          (name) => `Not in it: ${name}. To have it there: ${BRAND.command} copies ${name}`,
        ),
        ...thereText(root, there),
      ].join("\n"),
    );
    return EXIT.success;
  },
};
