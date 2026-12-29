/** `plugin look`, `plugin get`, `plugin updates`, `plugin update`, `plugin add`, `plugin try`, `plugin off` and `plugin on`: plugins of somebody else, and what the person does with them (plan §12). */
import { withdrawHook } from "@harness/hooks";
import { BRAND } from "@harness/protocol";
import type { Command, Invocation } from "../command.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import { yesOfLive } from "../parts/live-hooks.ts";
import { addFolder } from "../plugins/add.ts";
import { makeBundle } from "../plugins/bundle.ts";
import { getFrom, lookForUpdates, updateOne } from "../plugins/get.ts";
import { lookInto } from "../plugins/hub.ts";
import { turnOn } from "../plugins/moves.ts";
import { tryFolder } from "../plugins/try.ts";
import { tryWords } from "../plugins/try-words.ts";
import { hookFolders } from "../work/hook-places.ts";

export const pluginTry: Command = {
  name: "plugin try",
  places: ["FOLDER", "GOAL..."],
  options: { rights: { type: "string" } },
  summary:
    "check a plugin folder with the kit, and try its tools in a conversation that counts nothing as use",
  help: `The kit checks the folder first. If it passes, the folder goes into the store as a candidate. Nobody proposes it, so it
passes no gate and is not in use. The conversation is of origin test: its tools are there, and nothing it does is counted as use.
  ${BRAND.command} plugin try FOLDER GOAL    the conversation, with GOAL as its first message
  --rights a,b                             fewer rights than the plugin asks for, as in plugin add`,
  run: tryFolder,
};

export const pluginLook: Command = {
  name: "plugin look",
  places: ["PLACE", "NAME?"],
  options: {},
  summary: "look at plugins of somebody else before you add one: nothing of them runs",
  help: `PLACE is a folder or a git repository on this computer with an index (hub.json), or the folder of one plugin. It is only read.
  ${BRAND.command} plugin look PLACE         every plugin of the place: what it may do, and what you should know
  ${BRAND.command} plugin look PLACE NAME    one of them, whole. Exit code 1: it cannot be added
Nothing is fetched from the net. For an address: ${BRAND.command} plugin get ADDRESS.
That nothing was found is no proof that a plugin is good.`,
  run: lookInto,
};

const AT = { at: { type: "string" } } as const;
const AT_HELP =
  "  --at TAG|COMMIT     what this tag stands for, or this commit with its whole number. Without it: the newest";

export const pluginGet: Command = {
  name: "plugin get",
  places: ["ADDRESS", "NAME?"],
  options: {
    ...AT,
    to: { type: "string" },
    license: { type: "string" },
    rights: { type: "string" },
  },
  summary:
    "fetch a plugin of somebody else from a git address, after your yes, and add it as a candidate",
  help: `ADDRESS is https://HOST/PATH, ssh://USER@HOST/PATH or USER@HOST:PATH. You are asked before anything is fetched, and git brings one commit
into a folder of its own: no history, no program of it, no other repository that it points to, at most 64 MiB.
Then it goes the way of plugin add, with its look, its kit and its question. The address and the commit are written down.
  ${BRAND.command} plugin get ADDRESS         a repository that is one plugin, or the list of one with an index (hub.json)
  ${BRAND.command} plugin get ADDRESS NAME    one of the plugins, skills or profiles of its index
${AT_HELP}
  --to FOLDER         leave the files there too, so that you can read them and try the plugin
  --license TEXT      the licence, when the repository is one plugin
  --rights a,b        fewer rights than the plugin asks for, as in plugin add
Nobody is asked for a password. For a repository that is not open to all take its ssh address.`,
  run: getFrom,
};

export const pluginUpdates: Command = {
  name: "plugin updates",
  places: [],
  options: {},
  summary: "ask the addresses of your plugins whether they have a newer version",
  help: `It asks only for plugins that are in use and came with plugin get, and only when you call it. Nothing is added or changed.
Exit code 6: at least one address did not answer.`,
  run: lookForUpdates,
};

export const pluginUpdate: Command = {
  name: "plugin update",
  places: ["NAME"],
  options: { ...AT, rights: { type: "string" }, fixed: { type: "string" } },
  summary:
    "see what a newer version of a plugin has different, and add it as a candidate after your yes",
  help: `NAME is the ID of a plugin that is in use and came with plugin get. Its address is asked again, and before the question stands what is
different: files, tools, words that a model reads, and rights.
${AT_HELP}
  --rights a,b        what it may do. Without it the new version gets no right that the one in use does not have
  --fixed FILE        cases that go wrong now and right with it, for its trial, as in plugin add
The version in use stays until the new one has won its trial, and it stays in the store after that.`,
  run: updateOne,
};

export const pluginAdd: Command = {
  name: "plugin add",
  places: ["FOLDER", "NAME?"],
  options: {
    license: { type: "string" },
    rights: { type: "string" },
    fixed: { type: "string" },
  },
  summary:
    "add a plugin of somebody else as a candidate: the kit checks it, you say yes to its rights, and the gate decides",
  help: `The folder must be outside the harness's own folder, and must not be a link. The licence is needed: --license TEXT.
With NAME the folder is a place with an index, as in plugin look, and the licence is the one that the index names.
--rights a,b allows fewer rights than the plugin asks for; a right that it does not declare is refused.
A tool pack with 12 cases that show something gets a trial: what it may use is set aside with your yes, the night begins it, or you do with
${BRAND.command} evolve prove CHANGE. Every other plugin only waits, and you read that before the question.
A new version of a plugin that is in use comes in its place only with the same rights. With others it is a new part, with an ID of its own.
--fixed FILE names what such a version of a tool pack puts right: a list of cases as in cases.json that go wrong now. Without it no trial begins.
Nothing of it is in use after this: \`${BRAND.command} plugin try FOLDER "goal"\` tries it in one run.`,
  run: addFolder,
};

export const pluginBundle: Command = {
  name: "plugin bundle",
  places: ["NAME..."],
  options: { to: { type: "string" }, license: { type: "string" } },
  summary: "your plugins, skills and profiles of models as a folder for somebody else",
  help: `Without NAME it lists what could go. NAME is the ID of a plugin in use, skill.NAME for a skill of yours or profile.NAME for a profile.
  --to FOLDER     a folder that is not there yet, outside of the harness
  --license TEXT  the licence of what is yours, as SPDX writes it. A plugin of somebody else keeps its own
A profile of a model goes one by one: you are asked for each. Notes, conversations, learned rules and keys have no way into it.
Everything is searched for your names, addresses, keys, projects and notes first, as in ${BRAND.command} overlay export. It sends nothing.
Whoever gets the folder looks at it with ${BRAND.command} plugin look, and takes the parts that they choose.`,
  run: makeBundle,
};

export const pluginOff: Command = {
  name: "plugin off",
  places: ["ID"],
  options: {},
  summary: "turn a plugin off: no new task is given it, and it is kept",
  help: `The kernel puts the plugin into the archive. Nothing is removed: \`${BRAND.command} plugin on ID\` brings it back.`,
  run: (invocation) => switchTo(invocation, "off"),
};

export const pluginOn: Command = {
  name: "plugin on",
  places: ["ID"],
  options: {},
  summary: "turn a plugin on again",
  help: `The plugin that \`${BRAND.command} plugin off ID\` turned off comes back into use, with every byte it had, and gets 30 days before anybody
judges it again.`,
  run: (invocation) => switchTo(invocation, "on"),
};

/** The owner's connection does it, because putting a plugin away is the person's own word. */
async function switchTo(invocation: Invocation, state: "off" | "on"): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const words = tryWords(languageOf(io.env));
  const artifact_id = given.places[0] ?? "";
  // A hook that is put away loses its yes too, so when it comes back the owner says yes to it again. Only the yes of that hook is taken
  // back: read before the part goes, and never a yes that belongs to a hook of the program or of the owner with the same name.
  const yes =
    state === "off"
      ? await yesOfLive(
          await kernel.system(),
          kernel.appHome,
          artifact_id,
          hookFolders(kernel.appHome),
        )
      : null;
  if (state === "on") await turnOn(invocation, artifact_id);
  else await (await kernel.owner()).call("store.disable_organ", { artifact_id });
  if (yes !== null && yes !== "unreadable") await withdrawHook(kernel.appHome, yes.hook_id);
  const unread = yes === "unreadable";
  output.result({ artifact_id, state, yes_kept: unread }, () =>
    [
      state === "off" ? words.off(artifact_id) : words.on(artifact_id),
      ...(unread ? [look.warn(words.yesNotTaken(artifact_id))] : []),
    ].join("\n"),
  );
  return EXIT.success;
}
