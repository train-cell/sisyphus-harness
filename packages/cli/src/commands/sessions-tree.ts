/** `sessions tree`: the places where a conversation forked or went back, one line each, with the way on from each (extras §2). */
import { SessionTrees } from "@harness/runtime";
import type { Command } from "../command.ts";
import { EXIT } from "../exit.ts";
import { idIn, readNames } from "../names.ts";
import { familyLines, familyOf } from "../show/family.ts";
import { sessionNamed } from "../show/talk.ts";
import { placeLines, placesOf } from "../show/tree.ts";
import { empty } from "./history.ts";

export const sessionsTree: Command = {
  name: "sessions tree",
  places: ["SESSION"],
  options: {},
  summary: "the places where a conversation forked or went back, and how to go on from each",
  help: `SESSION is the beginning of an ID, as "sessions" shows it, its name, or "last". One line for each turn from which the conversation
goes on in two or more ways. A way that was left has a summary behind it. Each line names the command that goes on from that turn.
A fork is a conversation of its own: they stand above that as a tree, each below the one from which it began.`,
  async run(invocation) {
    const { given, output, kernel, look } = invocation;
    const [typed = ""] = given.places;
    if (!kernel.hasHome) return empty(invocation, { places: [] });
    const system = await kernel.system();
    const session_id = await sessionNamed(system, await idIn(kernel.appHome, typed));
    const tree = await new SessionTrees(system).read(session_id);
    const places = placesOf(tree);
    const family = await familyOf(system, session_id);
    const { kin } = family;
    const names = await readNames(kernel.appHome);
    output.result({ session_id, places, ...(kin.length === 0 ? {} : { forks: kin }) }, () =>
      [
        ...familyLines(family, { here: session_id, names, width: look.width }),
        ...placeLines(places, kin.length > 0),
      ].join("\n"),
    );
    return EXIT.success;
  },
};
