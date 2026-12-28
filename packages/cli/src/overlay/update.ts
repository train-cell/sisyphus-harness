/** `overlay update` and `overlay back`: a new release under the changes of a person, and the way back from it (plan §16.2). */

import { textOf } from "../arguments.ts";
import { askYes } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { mustAgree, YES } from "../history/ask.ts";
import { hasPerson } from "../io.ts";
import { facts, wrapped } from "../show/look.ts";
import { type GoingBack, OverlayRefused, type OwnCommit, type Updating } from "./engine.ts";
import { ASKS, answersFor, asked, notesText, textOfAll, wordsFor } from "./say.ts";
import type { OverlayWords } from "./words.ts";

export const overlayUpdate: Command = {
  name: "overlay update",
  places: [],
  options: {
    from: { type: "string" },
    release: { type: "string" },
    "keep-own-ring0": { type: "boolean" },
    ...YES,
  },
  summary: "put a new release under your changes",
  help: `It joins the release with your own commits in a folder of its own, installs and builds it there, and runs all of its checks. Only when they
have passed do the files here change, and the state before stays for "overlay back". Those programs run as you, and nothing holds them back:
take a release only from a place that you trust.
  --from PATH       a folder with the repository of the project, or a file of git bundle. Nothing is fetched from the network for it: get the
                    release with your own git first. When you have fetched it into this repository, PATH is its folder, and --release says
                    which one it is
  --release NAME    a tag, a branch or a commit in it. Without it: the state on which that folder stands
  --keep-own-ring0  your own versions of protected files stay. You are asked for that at a terminal, also with --yes
${ASKS}`,
  async run(invocation) {
    const { given, io, look, output } = invocation;
    const words = wordsFor(invocation);
    const from = textOf(given, "from");
    if (from === undefined || from === "") throw new UsageError(words.needsFrom);
    const release = textOf(given, "release");
    const wish = [
      `--from=${from}`,
      `--below=${io.cwd}`,
      ...(release === undefined ? [] : [`--release=${release}`]),
      ...(given.options["keep-own-ring0"] === true ? ["--keep-own-ring0"] : []),
    ];
    const shown = await explained(invocation, words, () =>
      asked<Updating>(invocation, words, "update", ...wish),
    );
    const lines = [
      words.update(shown.release, shown.from, shown.commits),
      ...(shown.own.length > 0 ? [words.stayYours(titles(shown.own))] : []),
      ...(shown.paths.length > 0 ? [words.filesHere(shown.paths)] : []),
      words.takesLong,
    ];
    const answers = answersFor(invocation);
    if (shown.protected.length > 0) {
      const paths = shown.protected.map(({ path }) => path);
      output.note(look.warn(wrapped(words.keepsOwn(paths), look.width)));
      // Such a decision is never the one of a script.
      if (!hasPerson(io)) throw new PersonNeeded(words.onlyYou);
      if (!(await askYes(io, words.askKeepsOwn, answers.unchanged)))
        throw new PersonNeeded(answers.unchanged);
    }
    const seen = textOfAll(shown.notes, lines, words, look);
    await mustAgree(invocation, seen, words.askUpdate, answers);
    const acts = [...wish, "--onto", shown.onto, "--to", shown.to];
    const done = await asked<Updating>(invocation, words, "update", ...acts);
    output.result(done, () =>
      [
        look.good(words.hasUpdated(done.release)),
        ...notesText(done.notes, words, look),
        wrapped(words.newKernel, look.width),
        look.quiet(words.wayBackFrom),
      ].join("\n"),
    );
    return EXIT.success;
  },
};

export const overlayBack: Command = {
  name: "overlay back",
  places: [],
  options: YES,
  summary: "the state before the last update",
  help: `The last three states before an update are kept. What you have done since the update is not lost: it stays below a name of git, which this
command says.
${ASKS}
It also works when the new version does not start.`,
  async run(invocation) {
    const { look, output } = invocation;
    const words = wordsFor(invocation);
    const shown = await asked<GoingBack>(invocation, words, "back");
    const lines = [
      words.back(shown.release),
      ...leftText(shown, words),
      ...(shown.paths.length > 0 ? [words.filesHere(shown.paths)] : []),
    ];
    const seen = textOfAll(shown.notes, lines, words, look);
    await mustAgree(invocation, seen, words.askBack, answersFor(invocation));
    const done = await asked<GoingBack>(invocation, words, "back", "--onto", shown.onto);
    output.result(done, () =>
      [
        look.good(words.isBack(done.release)),
        ...leftText(done, words).map((line) => wrapped(line, look.width)),
        wrapped(words.newKernel, look.width),
      ].join("\n"),
    );
    return EXIT.success;
  },
};

const titles = (own: readonly OwnCommit[]): string[] => own.map(({ title }) => title);

const leftText = ({ lost, left }: GoingBack, words: OverlayWords): string[] =>
  left === null ? [] : [words.isLeft(titles(lost), left)];

/** Before the refusal itself the person reads whose commits are meant, and how it can go on. */
async function explained<T>(
  { output, look }: Invocation,
  words: OverlayWords,
  act: () => Promise<T>,
): Promise<T> {
  try {
    return await act();
  } catch (error) {
    if (!(error instanceof OverlayRefused)) throw error;
    const { conflicts, protected: guarded, report, to } = error.more;
    const files = conflicts ?? guarded ?? [];
    if (files.length > 0) {
      const rows = files.map(({ path, own }): [string, string] => [path, whose(own, words)]);
      output.note(facts(rows, look.width));
    }
    if (report !== undefined && to !== undefined)
      output.note(wrapped(words.solveIt(report, to), look.width));
    else if (guarded !== undefined) output.note(wrapped(words.keepIt, look.width));
    throw error;
  }
}

const whose = (own: readonly OwnCommit[], words: OverlayWords): string =>
  own.length === 0
    ? words.inMerge
    : own.map(({ commit, title }) => `${commit.slice(0, 12)} ${title}`).join("\n");
