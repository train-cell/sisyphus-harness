/**
 * `overlay`: the local branch on which the changes of a person live, their own and the ones of the harness that they accept (plan §10.8,
 * §16.2). Each act is looked at first and shown, and it is done only on the commit that was shown.
 */
import { randomUUID } from "node:crypto";
import { BRAND } from "@harness/protocol";
import { textOf } from "../arguments.ts";
import { codeOf, messageOf } from "../cause.ts";
import type { Command, Invocation } from "../command.ts";
import { EXIT } from "../exit.ts";
import { OWNER_UNDO } from "../history/about.ts";
import { mustAgree, YES } from "../history/ask.ts";
import { facts, type Look, wrapped } from "../show/look.ts";
import type { Beginning, Dropping, Note, OwnCommit, Standing, Taking } from "./engine.ts";
import { overlayExport } from "./export.ts";
import { ASKS, answersFor, asked, notesText, textOfAll, wordsFor } from "./say.ts";
import { overlayBack, overlayUpdate } from "./update.ts";
import type { OverlayWords } from "./words.ts";

const CHANGE = `CHANGE is the ID of a change, as ${BRAND.command} overlay shows it.`;

export const overlay: Command = {
  name: "overlay",
  places: [],
  options: {},
  summary: "your own branch of the harness: its release, your changes on it, what waits",
  help: `The harness never writes to a branch by itself. You do that, one step at a time:
  ${BRAND.command} overlay begin          begin the branch at the state of now
  ${BRAND.command} overlay take CHANGE    put an accepted change on it
  ${BRAND.command} overlay drop CHANGE    take that change back
  ${BRAND.command} overlay update         put a new release under it
  ${BRAND.command} overlay back           the state before the last update
  ${BRAND.command} overlay export         a folder with your changes for the public project
A command that was stopped in the middle is finished or taken back by the next one.`,
  async run(invocation) {
    const { output, look } = invocation;
    const words = wordsFor(invocation);
    const seen = await asked<Standing>(invocation, words, "status");
    output.result(seen, () => standingText(seen, words, look));
    return EXIT.success;
  },
};

export const overlayBegin: Command = {
  name: "overlay begin",
  places: [],
  options: { release: { type: "string" }, "with-edits": { type: "boolean" }, ...YES },
  summary: "begin your own branch of the harness",
  help: `It begins at the commit on which the checkout stands now.
  --release COMMIT  the release from which you come, when you have commits of your own already
  --with-edits      put what is not committed yet, also new files, into a first commit
${ASKS}`,
  async run(invocation) {
    const { given, look, output } = invocation;
    const words = wordsFor(invocation);
    const release = textOf(given, "release");
    const wish = [
      ...(release === undefined ? [] : [`--release=${release}`]),
      ...(given.options["with-edits"] === true ? ["--with-edits"] : []),
    ];
    const shown = await asked<Beginning>(invocation, words, "begin", ...wish);
    const lines = [
      words.begin(shown.release),
      ...(shown.own.length > 0 ? [words.ownAlready(shown.own.length)] : []),
      ...(shown.edits.length > 0 ? [words.edits(shown.edits)] : []),
      ...(shown.beside.length > 0 ? [words.stayBeside(shown.beside)] : []),
      ...(shown.protected.length > 0 ? [words.protected(shown.protected)] : []),
    ];
    await mustAgree(
      invocation,
      textOfAll(shown.notes, lines, words, look),
      words.askBegin,
      answersFor(invocation),
    );
    const done = await asked<Beginning>(invocation, words, "begin", ...wish, "--onto", shown.onto);
    output.result(done, () => look.good(words.hasBegun));
    return EXIT.success;
  },
};

export const overlayTake: Command = {
  name: "overlay take",
  places: ["CHANGE"],
  options: YES,
  summary: "put an accepted change of the harness on your branch",
  help: `${CHANGE}
${ASKS}
The gate has to have accepted it, you have to have said yes to it, and the program must still be the one that it was measured with.`,
  async run(invocation) {
    const { given, look, output } = invocation;
    const [change = ""] = given.places;
    const words = wordsFor(invocation);
    const shown = await asked<Taking>(invocation, words, "take", "--", change);
    const seen = [
      facts([[change, shown.title]], look.width),
      wrapped(`${words.why}: ${shown.why}`, look.width, "  "),
      textOfAll(shown.notes, [words.take(shown.paths)], words, look),
    ].join("\n");
    await mustAgree(invocation, seen, words.askTake, answersFor(invocation));
    const done = await asked<Taking>(invocation, words, "take", "--onto", shown.onto, "--", change);
    output.result(done, () =>
      [
        look.good(words.hasTaken(change)),
        ...notesText(done.notes, words, look),
        wrapped(words.restart, look.width),
        look.quiet(words.wayBack(change)),
      ].join("\n"),
    );
    return EXIT.success;
  },
};

export const overlayDrop: Command = {
  name: "overlay drop",
  places: ["CHANGE"],
  options: YES,
  summary: "take a change of the harness off your branch again",
  help: `${CHANGE}
${ASKS}
A new commit takes it back, and everything that came later stays. When later changes are in the same lines nothing is done.`,
  async run(invocation) {
    const { given, look, output } = invocation;
    const [change = ""] = given.places;
    const words = wordsFor(invocation);
    const shown = await asked<Dropping>(invocation, words, "drop", "--", change);
    const seen = [
      facts([[change, shown.title]], look.width),
      textOfAll(shown.notes, [words.drop(shown.paths)], words, look),
    ].join("\n");
    await mustAgree(invocation, seen, words.askDrop, answersFor(invocation));
    const done = await asked<Dropping>(
      invocation,
      words,
      "drop",
      "--onto",
      shown.onto,
      "--",
      change,
    );
    const why = await undone(invocation, change);
    output.result({ ...done, undone: why === null }, () =>
      [
        look.good(words.hasDropped(change)),
        wrapped(why === null ? words.undone : words.notUndone(change, why), look.width),
        wrapped(words.restart, look.width),
      ].join("\n"),
    );
    return EXIT.success;
  },
};

export const OVERLAY: readonly Command[] = [
  overlay,
  overlayBegin,
  overlayTake,
  overlayDrop,
  overlayUpdate,
  overlayBack,
  overlayExport,
];

/** The record follows the code: whoever takes the change out does not want it. Null when it is written down. */
async function undone({ kernel }: Invocation, candidate_id: string): Promise<string | null> {
  try {
    const owner = await kernel.owner();
    const reason = OWNER_UNDO;
    await owner.call("promotion.roll_back", { command_id: randomUUID(), candidate_id, reason });
    return null;
  } catch (error) {
    // The code is out in any case, and the person can say it again with `undo`.
    return `${codeOf(error)}: ${messageOf(error)}`;
  }
}

function standingText(seen: Standing, words: OverlayWords, look: Look): string {
  const notes = notesText(seen.notes, words, look);
  if (seen.busy !== null) notes.unshift(look.warn(wrapped(words.busy(seen.busy), look.width)));
  if (seen.ended !== null) {
    const { how, kind, kept } = seen.ended;
    const said: Note[] = [{ code: how, about: [kind], text: how }];
    if (kept.length > 0) said.push({ code: "kept", about: kept, text: kept.join(", ") });
    notes.push(...notesText(said, words, look));
  }
  const lines: [string, string][] = [];
  if (seen.base !== null) lines.push([words.release, seen.release ?? seen.base]);
  lines.push([words.branch, seen.branch ?? words.noBranch]);
  if (seen.base !== null) lines.push([words.own, ownText(seen.own, words)]);
  if (seen.changed.length > 0) lines.push([words.changed, seen.changed.join(", ")]);
  if (seen.left_out.length > 0) lines.push([words.leftOut, seen.left_out.join(", ")]);
  if (seen.beside.length > 0) lines.push([words.beside, seen.beside.join(", ")]);
  if (seen.begun !== null || seen.conflicts.length > 0)
    lines.push([words.begun, [seen.begun, ...seen.conflicts].filter(Boolean).join(", ")]);
  const parts = [...notes, facts(lines, look.width)];
  if (seen.base === null) parts.push(wrapped(words.none, look.width));
  else if (!seen.is_on_it) parts.push(look.warn(wrapped(words.elsewhere, look.width)));
  if (seen.waits.length > 0)
    parts.push(
      [
        look.strong(words.waits),
        ...seen.waits.map(({ change, status, title }) =>
          wrapped(
            `${change}: ${title}. ${words.statuses[status]?.(change) ?? status}`,
            look.width,
            "  ",
          ),
        ),
      ].join("\n"),
    );
  return parts.join("\n\n");
}

const ownText = (own: readonly OwnCommit[], words: OverlayWords): string =>
  own.length === 0
    ? words.nothingOwn
    : own
        .map(({ title, change, is_out }) =>
          [title, ...(change === null ? [] : [change]), ...(is_out ? [words.isOut] : [])].join(
            " · ",
          ),
        )
        .join("\n");
