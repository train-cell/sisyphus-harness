/**
 * The settings of other agents in the home folder (plan §7.7). They are read only when the person asks for it. First there is
 * a preview of each item, and only what the person names is copied, exactly as it was shown. The files of the other program
 * are never changed.
 */
import { randomBytes } from "node:crypto";
import { lstat, mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ServerSettings } from "@harness/mcp";
import { type Place, placeOf, replaceFile, sha256Of } from "@harness/tools";
import { commandsOf } from "./commands.ts";
import { isPrivateFile, withoutCredentials } from "./credentials.ts";
import { instructionsIn } from "./instructions.ts";
import { serverOf, serversOf } from "./servers.ts";
import { sameName, skillAt } from "./skills.ts";
import { below, type Note, Source } from "./source.ts";

/** `profile`: how to work with one model. Only a bundle has one (`itemOf`). */
export type ItemKind = "instructions" | "skill" | "command" | "server" | "profile";
/** `different`: something else has this place already. It is written over only when the person says so. */
export type ItemState = "new" | "same" | "different";

interface PlannedFile {
  /** Below the app home. */
  readonly to: string;
  readonly bytes: Buffer;
  readonly isProgram: boolean;
}

export interface Item {
  /** Kind, program, name and content. Another content has another ID, so nobody copies what was not shown. */
  readonly id: string;
  readonly kind: ItemKind;
  readonly name: string;
  /** Below the home folder. */
  readonly from: string;
  readonly to: string;
  readonly bytes: number;
  readonly state: ItemState;
  /** The beginning of the text, or the settings of a server. */
  readonly preview: string;
  readonly notes: readonly string[];
  readonly files: readonly PlannedFile[];
  readonly server?: ServerSettings;
}

export interface HomePreview {
  readonly items: readonly Item[];
  /** What cannot be taken over, and why. */
  readonly notes: readonly Note[];
}

interface Program {
  readonly name: string;
  readonly instructions?: readonly [folder: string, file: string];
  readonly skills: string;
  readonly commands?: string;
  readonly servers?: readonly [file: string, member: string];
}

export const PROGRAMS: readonly Program[] = [
  {
    name: "claude",
    instructions: [".claude", "CLAUDE.md"],
    skills: ".claude/skills",
    commands: ".claude/commands",
    servers: [".claude.json", "mcpServers"],
  },
  {
    name: "codex",
    instructions: [".codex", "AGENTS.md"],
    skills: ".codex/skills",
    commands: ".codex/prompts",
  },
  { name: "agents", skills: ".agents/skills" },
];

/** Where the copies lie in the app home. They belong to the person: no improvement of the harness changes them. */
export const OWN = {
  instructions: "instructions",
  skills: "skills",
  commands: "commands",
  servers: "config/mcp.json",
  profiles: "profiles",
} as const;

const PREVIEW_LETTERS = 2_000;
const SKILL_BYTES = 5 << 20;
const SKILL_FILES = 200;
const SKIPPED = /(?:^|\/)(?:\.git|node_modules|__pycache__|\.venv)(?:\/|$)|(?:^|\/)\.DS_Store$/;

export async function previewHome(home: string, appHome: string): Promise<HomePreview> {
  const source = new Source(home, { followsLinks: true });
  const items: Item[] = [];
  for (const program of PROGRAMS) items.push(...(await itemsOf(source, program, appHome)));
  if (await isThere(join(home, ".codex/config.toml")))
    source.note(
      ".codex/config.toml",
      "its MCP servers are not read. Add them to the project's .mcp.json",
    );
  return { items: withoutTwins(source, items), notes: source.notes };
}

async function itemsOf(source: Source, program: Program, appHome: string): Promise<Item[]> {
  const items: Item[] = [];
  const add = async (
    item: Pick<Item, "kind" | "name" | "from" | "files" | "preview" | "notes" | "to">,
  ) => {
    const digest = sha256Of(
      item.files.map(({ to, bytes }) => `${to}\0${sha256Of(bytes)}`).join("\n"),
    );
    items.push({
      ...item,
      id: `${item.kind}:${program.name}:${item.name}@${digest.slice(0, 12)}`,
      bytes: item.files.reduce((sum, { bytes }) => sum + bytes.length, 0),
      state: await stateOf(appHome, item.to, item.files),
    });
  };
  if (program.instructions !== undefined) {
    const [folder, file] = program.instructions;
    const all = await instructionsIn(source, folder, [file]);
    const text = all.map((one) => `<!-- ${one.path} -->\n${one.text.trimEnd()}\n`).join("\n");
    if (text !== "") {
      const to = `${OWN.instructions}/${program.name}.md`;
      const files = [{ to, bytes: Buffer.from(text), isProgram: false }];
      const notes = notesFor(
        source,
        all.map(({ path }) => path),
      );
      const from = below(folder, file);
      await add({
        kind: "instructions",
        name: program.name,
        from,
        to,
        files,
        notes,
        preview: start(text),
      });
    }
  }
  for (const name of await source.folders(program.skills)) {
    const folder = below(program.skills, name);
    const skill = await skillAt(source, folder);
    if (skill === null) continue;
    const to = `${OWN.skills}/${skill.name}`;
    const planned = await skillFiles(source, folder, to);
    if (planned === null) continue;
    const notes = [
      ...planned.notes,
      ...(skill.asksFor === ""
        ? []
        : [`it asks for ${skill.asksFor}. A skill gets no right from that`]),
    ];
    const text =
      planned.files.find((file) => file.to === `${to}/SKILL.md`)?.bytes.toString("utf8") ?? "";
    await add({
      kind: "skill",
      name: skill.name,
      from: folder,
      to,
      files: planned.files,
      notes,
      preview: start(text),
    });
  }
  for (const command of program.commands === undefined
    ? []
    : await commandsOf(source, [program.commands])) {
    const to = `${OWN.commands}/${command.name.split(":").join("/")}.md`;
    const text = (await source.text(command.path))?.text ?? "";
    const files = [{ to, bytes: Buffer.from(text), isProgram: false }];
    const notes = notesFor(source, [command.path]);
    await add({
      kind: "command",
      name: command.name,
      from: command.path,
      to,
      files,
      notes,
      preview: start(text),
    });
  }
  if (program.servers !== undefined) {
    const own = await ownServers(appHome).catch((error: unknown) => {
      // The other items can still be copied. Adding a server to this file is refused later.
      source.note(OWN.servers, error instanceof Error ? error.message : String(error));
      return { servers: {} as Servers };
    });
    for (const { settings, path, without } of await serversOf(source, [program.servers])) {
      const text = JSON.stringify(entryOf(settings), null, 2);
      const old = own.servers[settings.name];
      const isSame = JSON.stringify(old) === JSON.stringify(entryOf(settings));
      items.push({
        id: `server:${program.name}:${settings.name}@${sha256Of(text).slice(0, 12)}`,
        ...{ kind: "server", name: settings.name, from: path, to: OWN.servers },
        bytes: Buffer.byteLength(text),
        state: old === undefined ? "new" : isSame ? "same" : "different",
        preview: start(text),
        notes: [
          ...(without.length > 0
            ? [`${without.join(", ")} is left out. Credentials are never imported`]
            : []),
          "it is a program or an address of somebody else. You are asked before it starts",
        ],
        files: [],
        server: settings,
      });
    }
  }
  return items;
}

/** A skill or a profile whose bytes somebody has read already, for example out of a bundle. It is copied like every other item. */
export async function itemOf(
  {
    kind,
    name,
    from,
    files,
  }: Pick<Item, "name" | "from"> & {
    readonly kind: "skill" | "profile";
    /** Of a skill below its folder. Of a profile the one file, by any name. */
    readonly files: readonly { readonly path: string; readonly bytes: Uint8Array }[];
  },
  appHome: string,
): Promise<Item> {
  const to = kind === "skill" ? `${OWN.skills}/${name}` : `${OWN.profiles}/${name}.json`;
  const planned = files.map(({ path, bytes }) => ({
    ...{ to: kind === "skill" ? `${to}/${path}` : to, bytes: Buffer.from(bytes) },
    isProgram: false,
  }));
  const digest = sha256Of(planned.map((file) => `${file.to}\0${sha256Of(file.bytes)}`).join("\n"));
  return {
    ...{ id: `${kind}:bundle:${name}@${digest.slice(0, 12)}`, kind, name, from, to },
    bytes: planned.reduce((sum, { bytes }) => sum + bytes.length, 0),
    state: await stateOf(appHome, to, planned),
    ...{ preview: "", notes: [], files: planned },
  };
}

/** The same thing in two programs is offered once. */
function withoutTwins(source: Source, items: readonly Item[]): Item[] {
  const kept: Item[] = [];
  for (const item of items) {
    const content = item.id.slice(item.id.lastIndexOf("@"));
    const same = kept.find(
      (other) =>
        other.kind === item.kind &&
        sameName(other.name) === sameName(item.name) &&
        item.kind !== "instructions",
    );
    if (same === undefined) kept.push(item);
    else if (same.id.endsWith(content)) continue;
    else {
      const note = `${same.from} has the same name and another content`;
      kept.push({ ...item, notes: [...item.notes, note] });
      source.note(item.from, note);
    }
  }
  return kept;
}

async function skillFiles(
  source: Source,
  folder: string,
  to: string,
): Promise<{ files: PlannedFile[]; notes: string[] } | null> {
  const names = (await source.files(folder, 6)).filter((name) => !SKIPPED.test(name));
  const files: PlannedFile[] = [];
  const notes: string[] = [];
  let size = 0;
  if (names.length > SKILL_FILES) {
    source.note(folder, `it has more than ${SKILL_FILES} files, so it is not copied`);
    return null;
  }
  for (const name of names) {
    if (isPrivateFile(name)) {
      notes.push(`${name} holds credentials and is left out`);
      continue;
    }
    const place = await placeOf(source.root, below(folder, name));
    const handle = await open(place.absolute, "r");
    let bytes: Buffer;
    let isProgram: boolean;
    try {
      const status = await handle.stat();
      size += status.size;
      if (size > SKILL_BYTES) {
        source.note(folder, `it is larger than ${SKILL_BYTES >> 20} MB, so it is not copied`);
        return null;
      }
      isProgram = (status.mode & 0o100) !== 0;
      bytes = await handle.readFile();
    } finally {
      await handle.close();
    }
    if (!bytes.includes(0)) {
      const { text, lines } = withoutCredentials(bytes.toString("utf8"));
      if (lines.length > 0 && !name.endsWith(".md")) {
        // Without it a program would do something else, and nobody would see why.
        source.note(
          below(folder, name),
          `line ${lines[0]} has a credential, so the skill is not copied`,
        );
        return null;
      }
      if (lines.length > 0) {
        notes.push(`a credential is left out of ${name} (line ${lines[0]})`);
        bytes = Buffer.from(text);
      }
    }
    files.push({ to: `${to}/${name}`, bytes, isProgram });
  }
  return { files, notes };
}

const start = (text: string): string =>
  text.length <= PREVIEW_LETTERS ? text : `${text.slice(0, PREVIEW_LETTERS).toWellFormed()}\n[…]`;

const notesFor = (source: Source, paths: readonly string[]): string[] =>
  source.notes.filter(({ path }) => paths.includes(path)).map(({ text }) => text);

async function stateOf(
  appHome: string,
  to: string,
  files: readonly PlannedFile[],
): Promise<ItemState> {
  const there = await Promise.all(files.map((file) => contentOf(join(appHome, file.to))));
  const isSame = files.every(({ bytes }, index) => there[index]?.equals(bytes) === true);
  const isFolder = files.some((file) => file.to !== to);
  if (isSame && (!isFolder || (await countBelow(join(appHome, to))) === files.length))
    return "same";
  return (await isThere(join(appHome, to))) ? "different" : "new";
}

async function countBelow(folder: string): Promise<number> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => !entry.isDirectory()).length;
}

async function contentOf(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch {
    // intentionally ignored: not there, or not readable, is another content in both cases
    return null;
  }
}

const isThere = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false,
  );

// Copying

export interface Copied {
  readonly id: string;
  readonly result: "copied" | "already there" | "refused";
  readonly why?: string;
}

export interface CopyOptions {
  /** Whether something else at the same place may be replaced. */
  readonly replaces?: boolean;
  readonly signal?: AbortSignal;
}

/** Copies the items with these IDs. An ID that the preview does not have is refused, for example after a change of the file. */
export async function copyItems(
  preview: HomePreview,
  ids: readonly string[],
  appHome: string,
  { replaces = false, signal = new AbortController().signal }: CopyOptions = {},
): Promise<Copied[]> {
  const done: Copied[] = [];
  for (const id of new Set(ids)) {
    // A disk may keep a name in the other form than the keyboard writes it.
    const item = preview.items.find((one) => one.id.normalize() === id.normalize());
    if (item === undefined) {
      done.push({
        id,
        result: "refused",
        why: "nothing has this ID now. Look at the preview again",
      });
    } else if (item.state === "same") {
      done.push({ id: item.id, result: "already there" });
    } else if (item.state === "different" && !replaces) {
      done.push({ id: item.id, result: "refused", why: `${item.to} has another content already` });
    } else {
      signal.throwIfAborted();
      done.push(await copied(item, appHome, replaces, signal));
    }
  }
  return done;
}

async function copied(
  item: Item,
  appHome: string,
  replaces: boolean,
  signal: AbortSignal,
): Promise<Copied> {
  try {
    if (item.server !== undefined) await addServer(appHome, item.server, replaces, signal);
    else if (item.kind === "skill") await putFolder(appHome, item, replaces);
    else for (const file of item.files) await putFile(appHome, file, replaces, signal);
    return { id: item.id, result: "copied" };
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { id: item.id, result: "refused", why };
  }
}

async function putFile(
  appHome: string,
  file: PlannedFile,
  replaces: boolean,
  signal: AbortSignal,
): Promise<void> {
  const place = await placeAt(appHome, file.to);
  await privateFolder(dirname(place.absolute));
  const old = await contentOf(place.absolute);
  const before = old !== null && replaces ? sha256Of(old) : null;
  await replaceFile(
    { place, bytes: file.bytes, before, mode: file.isProgram ? 0o700 : 0o600 },
    signal,
  );
}

/** A skill is there as a whole or not at all: it is written beside its place and gets its name at the end. */
async function putFolder(appHome: string, item: Item, replaces: boolean): Promise<void> {
  const place = await placeAt(appHome, item.to);
  const parent = dirname(place.absolute);
  await privateFolder(parent);
  const mark = randomBytes(6).toString("hex");
  const [part, old] = [join(parent, `.new-${mark}`), join(parent, `.old-${mark}`)];
  try {
    for (const { to, bytes, isProgram } of item.files) {
      const path = join(part, to.slice(item.to.length + 1));
      await privateFolder(dirname(path));
      const handle = await open(path, "wx", isProgram ? 0o700 : 0o600);
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
    const hasOld = await isThere(place.absolute);
    if (hasOld && !replaces) throw new Error(`${item.to} is there by now`);
    if (hasOld) await rename(place.absolute, old);
    try {
      await rename(part, place.absolute);
    } catch (error) {
      if (hasOld) await rename(old, place.absolute);
      throw error;
    }
  } finally {
    await rm(part, { recursive: true, force: true });
    await rm(old, { recursive: true, force: true });
  }
}

/** Where something goes in the app home. This can be the first thing that a person does here, so the home itself may not be there yet. */
async function placeAt(appHome: string, to: string): Promise<Place> {
  await privateFolder(appHome);
  return placeOf(appHome, to);
}

/** With all missing folders above it, each for the person alone. */
async function privateFolder(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
}

type Servers = { [name: string]: object };

async function ownServers(
  appHome: string,
): Promise<{ all: Readonly<Record<string, unknown>>; servers: Servers; before: string | null }> {
  const bytes = await readFile(join(appHome, OWN.servers)).catch((error: unknown) => {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") return null;
    throw new ServerFile(`it cannot be read, the system says ${code}`);
  });
  if (bytes === null) return { all: {}, servers: {}, before: null };
  let all: unknown;
  try {
    all = JSON.parse(bytes.toString("utf8"));
  } catch {
    // A run reads such a file too (`servers.ts`). Nothing of it is in the message, because it may hold a key.
    throw new ServerFile(
      "it has a comment, a comma too many or another thing that plain JSON has not, and writing it would lose that. Change it by hand",
    );
  }
  if (!isObject(all)) throw new ServerFile("it is no object");
  const servers = all.mcpServers ?? {};
  if (!isObject(servers)) throw new ServerFile("its member mcpServers is no object");
  return { all, servers: servers as Servers, before: sha256Of(bytes) };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The person's own file is in a state in which a program does not write it. */
class ServerFile extends Error {
  readonly code = "ERR_MCP_FILE";
  constructor(why: string) {
    super(`${OWN.servers} was not changed: ${why}`);
  }
}

async function addServer(
  appHome: string,
  settings: ServerSettings,
  replaces: boolean,
  signal: AbortSignal,
): Promise<void> {
  await changeServers(appHome, signal, (servers) => {
    if (Object.hasOwn(servers, settings.name) && !replaces)
      throw new ServerExists(`${OWN.servers} has a server ${settings.name} by now`);
    return { ...servers, [settings.name]: entryOf(settings) };
  });
}

/** Everything else in the file stays. Refused when somebody has changed the file since it was read. */
async function changeServers(
  appHome: string,
  signal: AbortSignal,
  change: (servers: Servers) => Servers,
): Promise<void> {
  const { all, servers, before } = await ownServers(appHome);
  const bytes = Buffer.from(
    `${JSON.stringify({ ...all, mcpServers: change(servers) }, null, 2)}\n`,
  );
  const place = await placeAt(appHome, OWN.servers);
  await privateFolder(dirname(place.absolute));
  await replaceFile({ place, bytes, before, mode: 0o600 }, signal);
}

class ServerExists extends Error {
  readonly code = "ERR_EXISTS";
}

/**
 * Writes a server that a person has named into their own file. It is checked like one that is read from there, and one with a credential
 * is refused, because the file is plain text and every program of the person can read it. Nothing is started.
 */
export async function setOwnServer(
  appHome: string,
  name: string,
  settings: Readonly<Record<string, unknown>>,
  { replaces = false, signal = new AbortController().signal }: CopyOptions = {},
): Promise<void> {
  await addServer(appHome, serverOf(name, settings), replaces, signal);
}

/** Takes a server out of the person's own file. */
export async function dropOwnServer(appHome: string, name: string): Promise<void> {
  await changeServers(appHome, new AbortController().signal, (servers) => {
    const { [name]: _gone, ...rest } = servers;
    if (!Object.hasOwn(servers, name))
      throw Object.assign(new Error(`${OWN.servers} has no server ${name}`), {
        code: "ERR_NOT_FOUND",
      });
    return rest;
  });
}

/** In the form that MCP clients share. */
function entryOf(settings: ServerSettings): object {
  const timeout = settings.limits?.callMs;
  const more = timeout === undefined ? {} : { timeout };
  if (settings.kind === "http") {
    const { url, headers, key } = settings;
    return {
      ...{ type: "http", url },
      ...(headers === undefined ? {} : { headers }),
      ...(key === undefined ? {} : { key }),
      ...more,
    };
  }
  const { command, args, env, keys } = settings;
  return {
    command,
    ...(args === undefined ? {} : { args }),
    ...(env === undefined ? {} : { env }),
    ...(keys === undefined ? {} : { keys }),
    ...more,
  };
}
