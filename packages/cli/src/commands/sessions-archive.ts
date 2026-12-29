/** `sessions archive SESSION`: takes a conversation out of the lists. Nothing is deleted: it stays in the history, and `--back` brings it back. */
import { BRAND } from "@harness/protocol";
import { archiveConversation, restoreConversation } from "../archive.ts";
import type { Command } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { idIn, readNames } from "../names.ts";
import { conversations } from "../show/standing.ts";
import { sessionNamed } from "../show/talk.ts";

export const sessionsArchive: Command = {
  name: "sessions archive",
  places: ["SESSION"],
  options: { back: { type: "boolean" } },
  summary: "take a conversation out of the lists. Nothing is deleted: it stays in the history",
  help: `  --back          puts it back into the lists
The lists are \`sessions\` here and in the terminal, the page, a phone and an editor. A task that begins in the conversation later brings it back.
SESSION is the beginning of an ID, "last", or the name that it has now. \`sessions --archived\` shows the ones that are out of the lists.
A conversation that waits for you stays in the list until you have answered it: ${BRAND.command} approve CODE, or deny CODE.`,
  async run({ given, output, kernel }) {
    const [typed = ""] = given.places;
    if (typed === "") throw new UsageError("name the conversation: sessions archive SESSION");
    if (!kernel.hasHome) throw new UsageError("there is no conversation yet");
    const { appHome } = kernel;
    const system = await kernel.system();
    const session_id = await sessionNamed(system, await idIn(appHome, typed));
    const short = session_id.slice(0, 20);
    if (given.options.back === true) {
      await restoreConversation(appHome, session_id);
      output.result({ session_id, archived: false }, () => `${short} is in the lists again`);
      return EXIT.success;
    }
    // Every conversation, also one that is out already: the question is whether it waits for the person.
    const all = await conversations(system, undefined, Date.now(), await readNames(appHome));
    const standing = all.sessions.find((one) => one.session_id === session_id)?.now;
    if (standing?.state === "waits") {
      const codes = standing.questions.map(({ code }) => code);
      const next =
        codes.length === 0
          ? `see what it waits for with ${BRAND.command} sessions`
          : `answer ${codes.join(", ")} first: ${BRAND.command} approve CODE, or deny CODE`;
      throw new UsageError(`${short} waits for you, so it stays in the list: ${next}`);
    }
    await archiveConversation(appHome, session_id);
    output.result({ session_id, archived: true }, () =>
      [
        `${short} is out of the lists. It stays in the history.`,
        `${BRAND.command} sessions --archived shows it, and ${BRAND.command} sessions archive ${short} --back puts it back`,
      ].join("\n"),
    );
    return EXIT.success;
  },
};
