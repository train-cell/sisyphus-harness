/** `sandbox`, `sandbox open` and `sandbox close`: which programs of this computer the commands of a run find (plan Appendix B). */
import { BRAND } from "@harness/protocol";
import { askYes } from "../ask.ts";
import type { Command } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { inTurn } from "../in-turn.ts";
import { hasPerson } from "../io.ts";
import {
  foldersOfPath,
  openedAt,
  pathOf,
  readSandbox,
  SANDBOX_FILE,
  type SandboxFile,
  withFolders,
  withoutFolders,
  writeSandbox,
} from "../work/sandbox-file.ts";

export const sandbox: Command = {
  name: "sandbox",
  places: [],
  options: {},
  summary: "what the commands of a run can use beside the project",
  help: `A command of a run has no network, writes only in the project, and finds the programs of the system. To let it find more, for example
Node.js or Rust: ${BRAND.command} sandbox open`,
  async run({ output, kernel }) {
    const file = await readSandbox(kernel.appHome);
    output.result(shown(file), () => fileText(file));
    return EXIT.success;
  },
};

const UNCHANGED = "nothing was changed";

export const sandboxOpen: Command = {
  name: "sandbox open",
  places: ["FOLDER..."],
  options: { yes: { type: "boolean", short: "y" } },
  summary: "let commands read these folders and run the programs in them",
  help: `Without FOLDER: the folders of the PATH of this terminal. A command can read them and change nothing there. Folders with keys, with the
data of this program and with projects stay closed, whatever is written here.
  -y, --yes       do not ask`,
  async run({ given, io, output, kernel }) {
    const before = await readSandbox(kernel.appHome);
    const named = await Promise.all(given.places.map((place) => openedAt(place, io.cwd)));
    const folders = named.length > 0 ? named : await foldersOfPath(io.env.PATH, before);
    const after = withFolders(before, folders);
    if (JSON.stringify(after) === JSON.stringify(before)) {
      output.result(shown(before), () => `Nothing new.\n${fileText(before)}`);
      return EXIT.success;
    }
    output.note(
      `Commands of a run will be able to read and run what is in:\n${lines(folders.map(({ folder }) => folder))}`,
    );
    if (given.options.yes !== true) {
      if (!hasPerson(io)) throw new PersonNeeded("nobody can be asked here. Add --yes");
      if (!(await askYes(io, "Open them?", UNCHANGED))) throw new PersonNeeded(UNCHANGED);
    }
    // Read again and written in a turn of the file, so that an open or a close that ran meanwhile stays in it.
    const written = await inTurn(kernel, SANDBOX_FILE, async () => {
      const now = await readSandbox(kernel.appHome);
      const next = withFolders(now, folders);
      await writeSandbox(kernel.appHome, next);
      return next;
    });
    output.result(shown(written), () => fileText(written));
    return EXIT.success;
  },
};

export const sandboxClose: Command = {
  name: "sandbox close",
  places: ["FOLDER..."],
  options: {},
  summary: "take folders away from the commands again",
  help: "Each FOLDER with everything below it. It counts from the next command on.",
  async run({ given, io, output, kernel }) {
    if (given.places.length === 0) throw new UsageError("say which FOLDER");
    const folders = await Promise.all(given.places.map((place) => openedAt(place, io.cwd)));
    const written = await inTurn(kernel, SANDBOX_FILE, async () => {
      const before = await readSandbox(kernel.appHome);
      const after = withoutFolders(
        before,
        folders.map(({ folder }) => folder),
      );
      await writeSandbox(kernel.appHome, after);
      return after;
    });
    output.result(shown(written), () => fileText(written));
    return EXIT.success;
  },
};

const shown = (file: SandboxFile) => ({ ...file, path: pathOf(file) });
const lines = (folders: readonly string[]) => folders.map((folder) => `  ${folder}`).join("\n");

function fileText(file: SandboxFile): string {
  const open = file.tools.length === 0 ? "" : `\nIt can also read:\n${lines(file.tools)}`;
  return `A command finds its programs in:\n${lines(pathOf(file))}${open}`;
}
