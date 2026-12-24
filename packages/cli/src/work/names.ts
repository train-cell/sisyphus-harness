/**
 * The files and folders that a goal names (plan H12, §11.6 E1): which ones are not in the project, and which names mean several files. It is
 * said and never decides: a name that is not there can be the very file that the task wants made.
 */
import { access } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { gitIn } from "@harness/context";

export interface NamesInGoal {
  /** Files and folders that are not there. A place outside of the project is not looked at. */
  readonly missing: readonly string[];
  /** A bare file name that stands in more than one folder, and not in the first one, with all of its places. */
  readonly several: readonly { readonly name: string; readonly places: readonly string[] }[];
}

const ADDRESS = /\b[a-z][a-z0-9+.-]*:\/\/\S+/giu;
/** A path with a folder in it, or the name of a file with a usual ending. */
const PLACE = /[\p{L}\p{N}_.@-]+(?:\/[\p{L}\p{N}_.@-]+)*\/?/gu;
const ENDING =
  /\.(?:[cm]?[jt]sx?|py|rs|go|md|json|toml|ya?ml|txt|sh|sql|css|html|[ch](?:pp)?|java|kt|swift|rb|php|csv|xml)$/;
/** Node.js, Vue.js and others are names of programs. */
const PROGRAM = /^[A-Z][a-z]+\.js$/;

export async function namesIn(goal: string, root: string): Promise<NamesInGoal> {
  // An accent can be a letter of its own, in the goal and on the disk. Both writings are one name.
  const found = goal.normalize("NFC").replace(ADDRESS, " ").match(PLACE) ?? [];
  const names = [...new Set(found.map((name) => name.replace(/\.+$/, "")))].filter(
    (name) =>
      !isAbsolute(name) &&
      !name.split("/").includes("..") &&
      !PROGRAM.test(name) &&
      (ENDING.test(name) || (name.length > 2 && name.endsWith("/"))),
  );
  if (names.length === 0) return { missing: [], several: [] };
  // intentionally ignored: without git only the place itself is looked at
  const listed = await gitIn(root)(["ls-files", "-co", "--exclude-standard", "-z"]).catch(() => "");
  const paths = listed.normalize("NFC").split("\0");
  const placesOf = (name: string) => paths.filter((path) => basename(path) === name).sort();
  const looked = await Promise.all(
    names.map(async (name) => {
      const isThere = await access(join(root, name)).then(
        () => true,
        () => false,
      );
      // A name without a folder can be a file in any of them.
      return { name, isThere, places: name.includes("/") ? [] : placesOf(name) };
    }),
  );
  return {
    missing: looked
      .filter(({ isThere, places }) => !isThere && places.length === 0)
      .map(({ name }) => name),
    several: looked
      .filter(({ isThere, places }) => !isThere && places.length > 1)
      .map(({ name, places }) => ({ name, places })),
  };
}

const MOST = 5;

/** The news for the model, in one line, or null when every name is clear. */
export function inputCheckText({ missing, several }: NamesInGoal): string | null {
  const said = [
    ...(missing.length === 0 ? [] : [`not in the project: ${listed(missing, ", ", "and")}`]),
    ...several
      .slice(0, MOST)
      .map(({ name, places }) => `${quoted(name)} can mean ${listed(places, " or ", "or")}`),
  ];
  if (said.length === 0) return null;
  // A file may have any name, also one that would end the frame.
  const line = `Input check of the names in the task: ${said.join("; ")}.`.replace(/</g, "\\u003c");
  return `<notice>\n${line}\n</notice>`;
}

const quoted = (name: string): string => JSON.stringify(name);

function listed(names: readonly string[], between: string, last: string): string {
  const more = names.length - MOST;
  return `${names.slice(0, MOST).map(quoted).join(between)}${more > 0 ? ` ${last} ${more} more` : ""}`;
}
