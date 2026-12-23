/**
 * `import`: what other coding agents have left in a project, which is read in place, and `import home`: what they keep in the home folder.
 * Nothing of the home folder is taken without a word about exactly that item (plan §7.7).
 */
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { Copied, HomePreview, Item, Note, ProjectSetup } from "@harness/importers";
import { BRAND } from "@harness/protocol";
import { visible } from "@harness/tools/text";
import { Person } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { hasPerson } from "../io.ts";
import { count, type Look, table, wrapped } from "../show/look.ts";

export const importProject: Command = {
  name: "import",
  places: ["FOLDER?"],
  options: {},
  summary: "what this project has for agents: instructions, skills, commands, MCP servers",
  help: `Reads AGENTS.md, CLAUDE.md, skills, commands and MCP servers of FOLDER, or of the folder you are in.
Nothing is written and nothing is started. A run reads them by itself.

What you keep in your home folder for other programs: ${BRAND.command} import home`,
  async run({ given, io, output, look }) {
    const root = resolve(io.cwd, given.places[0] ?? ".");
    if (!(await stat(root).catch(() => null))?.isDirectory())
      throw new UsageError(`${root} is no folder`);
    const { readProject } = await import("@harness/importers");
    const setup = await readProject(root);
    output.result({ root, ...withoutBodies(setup) }, () => projectText(root, setup, look));
    return EXIT.success;
  },
};

export const importHome: Command = {
  name: "import home",
  places: [],
  options: {
    copy: { type: "string", multiple: true },
    replace: { type: "boolean" },
    list: { type: "boolean" },
  },
  summary: "take over what you keep in your home folder for other agents, item by item",
  help: `Shows each item and asks. The files of the other program stay as they are, and keys are never copied.

  --list       only show what is there
  --copy ID    copy exactly this item, without a question. Can be given more than once
  --replace    also where something else has the place already`,
  async run(invocation) {
    const { given, io, output, look, kernel } = invocation;
    const { previewHome } = await import("@harness/importers");
    const preview = await previewHome(io.env.HOME ?? homedir(), kernel.appHome);
    const named = (given.options.copy ?? []) as readonly string[];
    if (named.length > 0) return copy(invocation, preview, named);
    const asks = given.options.list !== true && output.form === "human" && hasPerson(io);
    if (!asks) {
      output.result(
        { items: preview.items.map(shown), notes: preview.notes },
        () => `${homeText(preview, look)}`,
      );
      return EXIT.success;
    }
    const chosen = await choose(invocation, preview);
    if (chosen.length === 0) {
      output.result({ copied: [] }, () => "Nothing was copied.");
      return EXIT.success;
    }
    return copy(invocation, preview, chosen);
  },
};

async function choose({ io, output, look, given }: Invocation, preview: HomePreview) {
  const open = preview.items.filter(({ state }) => state !== "same");
  output.text(notesText(preview.notes, look));
  if (open.length === 0) return [];
  const chosen: string[] = [];
  const person = new Person(io);
  try {
    for (const [index, item] of open.entries()) {
      output.text(`\n${look.quiet(`${index + 1} of ${open.length}`)}\n${itemText(item, look)}`);
      const isTaken = item.state === "different" && given.options.replace !== true;
      if (isTaken) {
        output.text(look.warn(`${item.to} has another content. Only --replace writes over it.`));
        continue;
      }
      if (await person.yes("Copy this one?")) chosen.push(item.id);
      // Whoever leaves in the middle has not decided. Then nothing is copied at all.
      if (person.hasLeft && index < open.length - 1) return [];
    }
  } finally {
    person.close();
  }
  return chosen;
}

async function copy(
  { given, io, output, look, kernel }: Invocation,
  preview: HomePreview,
  ids: readonly string[],
): Promise<ExitCode> {
  const { copyItems } = await import("@harness/importers");
  const copied = await copyItems(preview, ids, kernel.appHome, {
    replaces: given.options.replace === true,
    signal: io.interrupted,
  });
  output.result({ copied }, () => copiedText(copied, preview, look));
  return copied.some(({ result }) => result === "refused") ? EXIT.failedCheck : EXIT.success;
}

/** What a program gets: no bytes, and no absolute path of the plan. */
function shown({ files, server, ...item }: Item) {
  return { ...item, files: files.map(({ to }) => to), is_server: server !== undefined };
}

function withoutBodies({ instructions, skills, commands, servers, notes }: ProjectSetup) {
  return {
    instructions: instructions.map(({ path, sha256, text }) => ({
      path,
      sha256,
      bytes: Buffer.byteLength(text),
    })),
    skills,
    commands: commands.map(({ body, ...command }) => ({
      ...command,
      bytes: Buffer.byteLength(body),
    })),
    servers: servers.map(({ settings, path, without }) => ({ name: settings.name, path, without })),
    notes,
  };
}

function projectText(root: string, setup: ProjectSetup, look: Look): string {
  const { instructions, skills, commands, servers, notes } = withoutBodies(setup);
  const part = (title: string, rows: readonly (readonly string[])[]): string[] =>
    rows.length === 0 ? [] : [look.strong(title), table(rows, look.width), ""];
  const lines = [
    ...part(
      "Instructions",
      instructions.map(({ path, bytes }) => [path, count(bytes, "byte")]),
    ),
    ...part(
      "Skills",
      skills.map(({ name, description }) => [name, description]),
    ),
    ...part(
      "Commands",
      commands.map(({ name, description, path }) => [`/${name}`, description || path]),
    ),
    ...part(
      "MCP servers",
      servers.map(({ name, path, without }) => [
        name,
        without.length === 0 ? path : `${path}, without ${without.join(", ")}`,
      ]),
    ),
  ];
  if (lines.length === 0) return `${root} has nothing for agents.\n${notesText(notes, look)}`;
  return `${lines.join("\n")}${notesText(notes, look)}`;
}

function homeText({ items, notes }: HomePreview, look: Look): string {
  if (items.length === 0) return `Nothing to take over.\n${notesText(notes, look)}`;
  const rows = items.map((item) => [item.id, item.kind, stateOf(item), item.from]);
  return [
    table(rows, look.width),
    "",
    `Copy one with: ${BRAND.command} import home --copy ID`,
    notesText(notes, look),
  ].join("\n");
}

const stateOf = ({ state }: Item): string =>
  ({ new: "new", same: "already there", different: "another content is there" })[state];

function itemText(item: Item, look: Look): string {
  const { kind, name, from, to, bytes, preview, notes } = item;
  return [
    look.strong(`${kind} ${name}`),
    `from ~/${from}`,
    `to   ${to} (${count(bytes, "byte")})`,
    ...notes.map((note) => look.warn(wrapped(note, look.width))),
    look.quiet(wrapped(visible(preview.trimEnd()), look.width, "  | ")),
  ].join("\n");
}

function copiedText(copied: readonly Copied[], { items }: HomePreview, look: Look): string {
  return copied
    .map(({ id, result, why }) => {
      const item = items.find((one) => one.id === id);
      const name = item === undefined ? id : `${item.kind} ${item.name}`;
      if (result === "refused") return look.bad(`✗ ${name}: ${why ?? "refused"}`);
      return `✓ ${name}: ${result}`;
    })
    .join("\n");
}

const notesText = (notes: readonly Note[], look: Look): string =>
  notes.map(({ path, text }) => look.quiet(wrapped(`${path}: ${text}`, look.width))).join("\n");
