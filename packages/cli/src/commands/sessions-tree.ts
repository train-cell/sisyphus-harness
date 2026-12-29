/** `sessions tree`: the places where a conversation forked or went back, one line each, with the way on from each (extras §2). */
import { SessionTrees } from "@harness/runtime";
import type { Command } from "../command.ts";
import { EXIT } from "../exit.ts";
import { idIn } from "../names.ts";
import { sessionNamed } from "../show/talk.ts";
import { placeLines, placesOf } from "../show/tree.ts";
import { empty } from "./history.ts";

export const sessionsTree: Command = {
  name: "sessions tree",
  places: ["SESSION"],
  options: {},
  summary: "the places where a conversation forked or went back, and how to go on from each",
  help: `SESSION is the beginning of an ID, as "sessions" shows it, its name, or "last". One line for each turn from which the conversation
goes on in two or more ways. A way that was left has a summary behind it. Each line names the command that goes on from that turn.`,
  async run(invocation) {
    const { given, output, kernel } = invocation;
    const [typed = ""] = given.places;
    if (!kernel.hasHome) return empty(invocation, { places: [] });
    const system = await kernel.system();
    const session_id = await sessionNamed(system, await idIn(kernel.appHome, typed));
    const tree = await new SessionTrees(system).read(session_id);
    const places = placesOf(tree);
    output.result({ session_id, places }, () => placeLines(places).join("\n"));
    return EXIT.success;
  },
};
