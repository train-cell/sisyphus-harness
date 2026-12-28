/** `plugin try`, `plugin off` and `plugin on`: a plugin is tried from a folder, and turned off and on (plan §12, point 6). */
import { withdrawHook } from "@harness/hooks";
import { BRAND } from "@harness/protocol";
import type { Command, Invocation } from "../command.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import { yesOfLive } from "../parts/live-hooks.ts";
import { addFolder } from "../plugins/add.ts";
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

export const pluginAdd: Command = {
  name: "plugin add",
  places: ["FOLDER"],
  options: { license: { type: "string" }, rights: { type: "string" } },
  summary:
    "add a plugin of somebody else as a candidate: the kit checks it, you say yes to its rights, and the gate decides",
  help: `The folder must be outside the harness's own folder, and must not be a link. The licence is needed: --license TEXT.
--rights a,b allows fewer rights than the plugin asks for; a right that it does not declare is refused.
A new version of a plugin that is in use comes in its place only with the same rights. With others it is a new part, with an ID of its own.
Nothing of it is in use after this: \`${BRAND.command} plugin try FOLDER "goal"\` tries it in one run.`,
  run: addFolder,
};

export const pluginOff: Command = {
  name: "plugin off",
  places: ["ID"],
  options: {},
  summary: "turn a plugin off: no run is given it, and it is kept",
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
