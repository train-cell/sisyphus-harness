/** `sessions find WORDS`: the words in the names, goals and messages of the conversations of this computer, newest first (plan M1.9). */
import { BRAND } from "@harness/protocol";
import { numberOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { type Finding, findConversations, MOST_HITS } from "../show/finding.ts";
import { fit, localTime } from "../show/look.ts";
import { USUAL } from "./history.ts";

export const sessionsFind: Command = {
  name: "sessions find",
  places: ["WORDS..."],
  options: { limit: { type: "string" } },
  summary: "look for words in the names, goals and messages of the conversations, newest first",
  help: `WORDS are looked for in the names, goals and messages of the conversations of this computer. Accents and capitals do not matter,
and a Greek word is found in its other forms too. Each hit has a line of its own, with the words around it. Secrets are taken out of it.
An aside (${BRAND.command} tui, /aside) is in no list, so it is not found either.

  --limit N   at most N hits (${USUAL}; at most ${MOST_HITS}). The kernel gives its best ones, and they are shown newest first
  --json      the words and the hits, each with its conversation, name, role, time and passage`,
  run: find,
};

async function find({ given, output, kernel, look }: Invocation): Promise<ExitCode> {
  const words = given.places.join(" ").trim();
  if (words === "")
    throw new UsageError(`sessions find needs WORDS, like ${BRAND.command} sessions find "πρώτο"`);
  const limit = numberOf(given, "limit") ?? USUAL;
  if (limit < 1 || limit > MOST_HITS) throw new UsageError(`--limit takes 1 to ${MOST_HITS}`);
  if (!kernel.hasHome) {
    output.result({ words, hits: [] }, () => `Nothing has these words yet: ${words}`);
    return EXIT.success;
  }
  const found: Finding = await findConversations(kernel, words, limit);
  output.result(found, () =>
    found.hits.length === 0
      ? `Nothing in the conversations of this computer has the words "${words}".`
      : found.hits
          .map((hit) => {
            const label = (hit.name ?? hit.session_id.slice(0, 20)).replace(/\s+/gu, " ");
            return fit(`${localTime(hit.created_at)}  ${label}: ${hit.passage}`, look.width);
          })
          .join("\n"),
  );
  return EXIT.success;
}
