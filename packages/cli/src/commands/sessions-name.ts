/** `sessions name`: a name of the person for a conversation. It stays on this computer, and no model reads it. */
import type { Command } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { giveName, idIn, takeName } from "../names.ts";
import { sessionNamed } from "../show/talk.ts";

export const sessionsName: Command = {
  name: "sessions name",
  places: ["SESSION", "NAME..."],
  options: { remove: { type: "boolean" } },
  summary: "give a conversation a name, so that you find it again",
  help: `  --remove        takes the name away
SESSION is the beginning of an ID, "last", or the name that it has now. "sessions" shows the name, and --session finds the conversation by it.
A name belongs to one conversation. No model reads it.`,
  async run({ given, output, kernel }) {
    const [typed = "", ...words] = given.places;
    const isTaken = given.options.remove === true;
    if (isTaken === words.length > 0)
      throw new UsageError("give the new name, or --remove to take the name away");
    if (!kernel.hasHome) throw new UsageError("there is no conversation yet");
    const { appHome } = kernel;
    const session_id = await sessionNamed(await kernel.system(), await idIn(appHome, typed));
    if (isTaken) {
      await takeName(appHome, session_id);
      output.result({ session_id, name: null }, () => `${session_id.slice(0, 20)} has no name`);
      return EXIT.success;
    }
    const name = await giveName(appHome, session_id, words.join(" "));
    output.result({ session_id, name }, () => `${session_id.slice(0, 20)} is called ${name}`);
    return EXIT.success;
  },
};
