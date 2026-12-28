/** `copies`: what the copies of a project get although git does not know it, such as `node_modules` (f-more-2 §2). */
import { BRAND } from "@harness/protocol";
import { textOf } from "../arguments.ts";
import type { Command } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { missingIn, placesOf } from "../work/bring.ts";
import { COPIES_FILE, nameIn, readCopies, setCopies } from "../work/copy-names.ts";
import { projectAt } from "../work/project.ts";

export const copies: Command = {
  name: "copies",
  places: ["NAME..."],
  options: { remove: { type: "boolean" }, project: { type: "string", short: "C" } },
  summary: "what a copy of a project gets although git does not know it, such as node_modules",
  help: `A task with --mode worktree, the parts of a task and a fork work in copies that begin with a commit. What git leaves out is not in them, and a
run has no network to fetch it. NAME is a folder or a file that each new copy gets from now on. Without a slash it is meant in every folder of
the project, as in .gitignore, and with one it is one place:
  ${BRAND.command} copies node_modules .venv      each copy has its own. What a run changes there changes nothing in the project
  ${BRAND.command} copies                         what the copies of this project get
  ${BRAND.command} copies --remove node_modules   not any more
Files with the names of keys, such as .env, never go into a copy. It is kept in ${COPIES_FILE} of the folder of the program.
  -C, --project DIR   the project (the folder you are in)`,
  async run({ given, io, output, kernel }) {
    const { root } = (await projectAt(textOf(given, "project") ?? io.cwd, io.env)).ref;
    const { names: before } = await readCopies(kernel.appHome, root, io.env);
    const named = [...new Set(given.places.map(nameIn))];
    let names = before;
    if (given.options.remove === true) {
      const strange = named.find((name) => !before.includes(name));
      if (strange !== undefined)
        throw new UsageError(`the copies of ${root} do not get ${strange}`);
      if (named.length === 0) throw new UsageError("--remove needs a NAME");
      names = before.filter((name) => !named.includes(name));
    } else {
      const [first] = Object.entries((await placesOf(root, named)).missing);
      if (first !== undefined)
        throw new UsageError(`${first[0]} cannot go into a copy: ${first[1]}`);
      names = [...new Set([...before, ...named])];
    }
    if (named.length > 0) await setCopies(kernel.appHome, root, names, io.env);
    const missing = await missingIn(root, names);
    output.result({ project: root, names, missing }, () =>
      [
        names.length === 0
          ? `A copy of ${root} has what its commit has, and nothing else.`
          : `Each new copy of ${root} gets: ${names.join(", ")}`,
        ...missing.map(
          (name) => `Not in it: ${name}. To have it there: ${BRAND.command} copies ${name}`,
        ),
      ].join("\n"),
    );
    return EXIT.success;
  },
};
