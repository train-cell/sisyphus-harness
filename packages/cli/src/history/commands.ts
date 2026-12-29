/**
 * `undo`, `restore` and `evolve …`: what the harness changes in itself, in the hands of the person (plan §4 rule 6, §10.4, H12, Appendix J4).
 * Whatever goes back asks no model and no switch.
 */

import { randomUUID } from "node:crypto";
import { type AnyChange, standingOf } from "@harness/bff/wire";
import { BRAND, type ContractTypes, type KernelClient } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import { numberOf, textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { type MissingPart, missingParts, missingText } from "../parts/missing.ts";
import { fit, wrapped } from "../show/look.ts";
import { aboutOf, afterYes, idOf, shortChange, whatOf } from "./about.ts";
import { readable, sayNo, sayYes, waiting } from "./approval.ts";
import { mustAgree, YES } from "./ask.ts";
import { allChanges, changeOf, changeText, findChange } from "./changes.ts";
import { accountsText } from "./costs.ts";
import { languageOf } from "./language.ts";
import { evolveProve } from "./prove.ts";
import { goodText, restoredText } from "./restore.ts";
import { statusOf, statusText, switchAll } from "./status.ts";
import { evolveSwitches } from "./switches.ts";
import { copyOf, takeBack, undoOf, undoText } from "./undo.ts";
import { type Words, wordsIn } from "./words.ts";

type Status = ContractTypes["CandidateStatus"];

const CHANGE = `CHANGE is its ID or the beginning of it, as ${BRAND.command} history shows it, or "last".`;
const YES_HELP = "  -y, --yes       do not ask again. Needed where there is no terminal";

const wordsFor = ({ io }: Invocation): Words => wordsIn(languageOf(io.env));

export const undo: Command = {
  name: "undo",
  places: ["CHANGE"],
  options: {
    ...YES,
    reason: { type: "string" },
    "force-overwrite-drift": { type: "boolean" },
  },
  summary: "take back a change that the harness has made in itself",
  help: `${CHANGE}
  --reason WORDS  why, for the record
${YES_HELP}
  --force-overwrite-drift
                  write over files of this part that you have edited. A copy of them stays, and you see where
Changes that came later and stand on it go with it, and you see them first. A file that you have edited is not written over.`,
  async run(invocation) {
    const { given, output, kernel, look } = invocation;
    const words = wordsFor(invocation);
    const owner = await kernel.owner();
    const change = await findChange(owner, given.places[0] ?? "", words, ["promoted", "canary"]);
    const letsEditsGo = given.options["force-overwrite-drift"] === true;
    const wish = await undoOf(owner, change, words, letsEditsGo);
    const question = wish.later.length > 0 ? words.askUndoAll : words.askUndo;
    await mustAgree(invocation, undoText(wish, words, look), question, words);
    const { story, isEdited } = await takeBack(owner, wish, textOf(given, "reason"), words);
    if (isEdited) {
      output.result({ ...story, is_edited: true }, () =>
        [look.bad(`✗ ${words.edited}`), words.sayEditsGo(shortChange(idOf(change)))].join("\n"),
      );
      return EXIT.reconcile;
    }
    const copy = copyOf(kernel.appHome, wish);
    output.result({ ...story, ...(copy === null ? {} : { copy_of_edits: copy }) }, () =>
      [
        look.good(fit(words.undone(whatOf(change, words)), look.width)),
        words.undoneNow,
        ...(copy === null ? [] : [words.editsAre(copy)]),
      ].join("\n"),
    );
    return EXIT.success;
  },
};

export const restore: Command = {
  name: "restore",
  places: [],
  options: { ...YES, "last-good": { type: "boolean" } },
  summary: "bring the harness back to its last good state",
  help: `  --last-good     the last state of all its parts that was known to be good
${YES_HELP}
It needs no model and works with every switch off. Files that you have edited are shown and stay as they are.`,
  async run(invocation) {
    const { given, output, kernel, look } = invocation;
    if (given.options["last-good"] !== true)
      throw new UsageError(`say which state: ${BRAND.command} restore --last-good`);
    const words = wordsFor(invocation);
    const owner = await kernel.owner();
    const found = await owner.call("store.last_good", {});
    const { state, back } = found;
    const missing = await missingParts(owner, kernel.appHome);
    const shown = goodText(found, words, look, missing.map(sayMissing(invocation)));
    if (state === null || back === null || back.parts.length === 0) {
      output.result({ ...found, restored: null, missing }, () => shown);
      return (back?.left.length ?? 0) + missing.length > 0 ? EXIT.reconcile : EXIT.success;
    }
    await mustAgree(invocation, shown, words.askRestore, words);
    const { state_id } = state;
    const done = await owner.call("store.restore_good", { command_id: randomUUID(), state_id });
    const still = await missingParts(owner, kernel.appHome);
    output.result({ ...done, missing: still }, () =>
      restoredText(done, words, look, still.map(sayMissing(invocation))),
    );
    return done.left.length + still.length > 0 ? EXIT.reconcile : EXIT.success;
  },
};

const sayMissing =
  ({ io }: Invocation) =>
  (one: MissingPart): string =>
    missingText(one, languageOf(io.env));

export const evolveKeep: Command = {
  name: "evolve keep",
  places: [],
  options: YES,
  summary: "keep the present state of the harness as the last good one",
  help: `${YES_HELP}
From then on ${BRAND.command} restore --last-good comes back to it.`,
  async run(invocation) {
    const { output, kernel, look } = invocation;
    const words = wordsFor(invocation);
    const owner = await kernel.owner();
    const found = await owner.call("store.last_good", {});
    await mustAgree(invocation, goodText(found, words, look), words.askKeep, words);
    const { live_sha256 } = found;
    const state = await owner.call("store.keep_good", { command_id: randomUUID(), live_sha256 });
    output.result(state, () => look.good(words.kept));
    return EXIT.success;
  },
};

export const evolveShow: Command = {
  name: "evolve show",
  places: ["CHANGE"],
  options: {},
  summary: "what a change does, why, how it was tested and how it goes",
  help: CHANGE,
  async run(invocation) {
    const { given, io, output, kernel, look } = invocation;
    const system = await kernel.system();
    const found = await findChange(system, given.places[0] ?? "", wordsFor(invocation));
    const change = await changeOf(system, kernel.appHome, found);
    const shown = await changeText(change, languageOf(io.env), look);
    output.result(change, () => shown);
    return EXIT.success;
  },
};

export const evolveApprove: Command = {
  name: "evolve approve",
  places: ["CHANGE"],
  options: YES,
  summary: "say yes to a change of the harness that waits for you",
  help: `${CHANGE}
${YES_HELP}
A correction of yours is in use at once. Every other change is watched first, then tried in some conversations, and goes back by itself
when they go worse.`,
  async run(invocation) {
    const { given, io, output, kernel, look } = invocation;
    const words = wordsFor(invocation);
    const owner = await kernel.owner();
    const change = await readable(owner, kernel.appHome, given.places[0] ?? "", words);
    const seen = await changeText(change, languageOf(io.env), look);
    await mustAgree(invocation, seen, words.askYes, words);
    const story = await sayYes(owner, change.proposal, words);
    output.result(story, () =>
      [
        look.good(fit(words.accepted(whatOf(change.proposal, words)), look.width)),
        wrapped(afterYes(story, words), look.width),
      ].join("\n"),
    );
    return EXIT.success;
  },
};

export const evolveReject: Command = {
  name: "evolve reject",
  places: ["CHANGE"],
  options: { ...YES, reason: { type: "string" } },
  summary: "say no to a change of the harness, also before its trial has begun or ended",
  help: `${CHANGE}
  --reason WORDS  why, for the record. The same change does not come again
${YES_HELP}`,
  async run(invocation) {
    const { given, output, kernel, look } = invocation;
    const words = wordsFor(invocation);
    const owner = await kernel.owner();
    const change = await waiting(owner, given.places[0] ?? "", words, { isNo: true });
    const about = aboutOf(change, words).map(([name, text]) => `${name}: ${text}`);
    const lines = [shortChange(idOf(change)), ...about].map((line) => fit(line, look.width));
    await mustAgree(invocation, lines.join("\n"), words.askNo, words);
    const done = await sayNo(owner, change, textOf(given, "reason"), words);
    output.result(done, () => look.good(fit(words.refusedNow(whatOf(change, words)), look.width)));
    return EXIT.success;
  },
};

export const evolve: Command = {
  name: "evolve",
  places: [],
  options: {},
  summary: "whether the harness improves itself, and what waits for you",
  help: `  ${BRAND.command} evolve on | off          whether it looks for improvements at all (off)
  ${BRAND.command} evolve auto on | off     whether harmless changes that passed every test come into use without your yes (off)
  ${BRAND.command} evolve show CHANGE       what a change does and how it was tested
  ${BRAND.command} evolve prove CHANGE      try it now, and do not wait for the night
  ${BRAND.command} evolve approve CHANGE    say yes, or no with: evolve reject CHANGE
  ${BRAND.command} evolve costs             what it has spent on that, and what it saves
  ${BRAND.command} undo CHANGE              take it back
  ${BRAND.command} restore --last-good      bring everything back to the last good state`,
  async run(invocation) {
    const { output, kernel, look } = invocation;
    const seen = await statusOf(await kernel.system());
    output.result(seen, () => statusText(seen, languageOf(invocation.io.env), look));
    return EXIT.success;
  },
};

const switching = (name: string, on: boolean, summary: string, more: string): Command => ({
  name,
  places: [],
  options: {},
  summary,
  help: more,
  async run(invocation) {
    const { output, kernel, look } = invocation;
    const owner = await kernel.owner();
    await switchAll(owner, on);
    const seen = await statusOf(owner);
    output.result(seen, () => statusText(seen, languageOf(invocation.io.env), look));
    return EXIT.success;
  },
});

export const evolveOn = switching(
  "evolve on",
  true,
  "let the harness look for improvements of itself",
  `It looks for what goes wrong, by codes and numbers and never by your words, and tests a change on examples of its own.
It also lets ${BRAND.command} plugins review mark the plugins that nobody uses; that begins only when you call it. It is the same as
${BRAND.command} flags set with evolve.observe, evolve.propose and evolve.homeostasis, and the kill switch of the kernel.`,
);
export const evolveOff = switching(
  "evolve off",
  false,
  "stop the harness from changing itself",
  "What is in use stays. Taking a change back works all the time.",
);

export const evolveAuto: Command = {
  name: "evolve auto",
  places: ["on|off"],
  options: {},
  summary: "whether harmless changes that passed every test need your yes",
  help: `With on they come into use without a question, and go back by themselves when they do harm. It counts only when Ring 0 is sealed
and the harness improves itself (${BRAND.command} evolve on).
Off ends no trial that has begun in real conversations. The answer names it, and ${BRAND.command} undo takes it back.`,
  async run(invocation) {
    const { given, output, kernel, look } = invocation;
    const [word] = given.places;
    if (word !== "on" && word !== "off")
      throw new UsageError(`say on or off: ${BRAND.command} evolve auto off`);
    const owner = await kernel.owner();
    const wish = { command_id: randomUUID(), enabled: word === "on" };
    await owner.call("guards.set_autopromote", wish);
    const seen = await statusOf(owner);
    output.result(seen, () => statusText(seen, languageOf(invocation.io.env), look));
    return EXIT.success;
  },
};

/** So many of the changes that failed are named before the question. */
const NEWEST_BAD = 5;

export const evolveRelease: Command = {
  name: "evolve release",
  places: ["MODEL"],
  options: YES,
  summary: "let a model change the harness again after three bad changes",
  help: `MODEL is PROVIDER/MODEL as ${BRAND.command} evolve shows it, or "all" for the stop that holds every model.
A model that is stopped for itself has to be named.
${YES_HELP}`,
  async run(invocation) {
    const { given, output, kernel, look } = invocation;
    const words = wordsFor(invocation);
    const typed = given.places[0] ?? "";
    const at = typed.indexOf("/");
    if (typed !== "all" && at < 1)
      throw new UsageError(`MODEL is PROVIDER/MODEL or all, not "${typed}"`);
    const model =
      typed === "all" ? null : { provider_id: typed.slice(0, at), model_id: typed.slice(at + 1) };
    const owner = await kernel.owner();
    const who = model === null ? words.everybody : oneLine(typed, 200);
    const { everybody, models } = await owner.call("ability.brake", {});
    const row =
      model === null
        ? everybody
        : models.find(
            (one) => one.provider_id === model.provider_id && one.model_id === model.model_id,
          )?.row;
    let released = false;
    // The count begins anew also for one that is not stopped yet, so that needs a yes too. Where nothing has failed, there is nothing to ask.
    if (row !== undefined && row.failed > 0) {
      const state = row.holds ? words.brakeHolds : words.notYetHeld;
      const newest = row.candidates.slice(0, NEWEST_BAD).map(shortChange).join(", ");
      const lines = [`! ${state(who, row.failed)}`, words.newestBad(newest), words.countNoMore];
      const shown = lines.map((line) => wrapped(line, look.width)).join("\n");
      await mustAgree(invocation, shown, words.askRelease, words);
      const wish = { command_id: randomUUID(), model };
      ({ released } = await owner.call("ability.release_brake", wish));
    }
    const seen = await statusOf(owner);
    // Another one may still be stopped, so the whole state comes with it.
    output.result({ released, ...seen }, () =>
      [
        released ? look.good(words.released(who)) : words.notHeld(who),
        statusText(seen, languageOf(invocation.io.env), look),
      ].join("\n\n"),
    );
    return EXIT.success;
  },
};

const TRIALS = 10;
const MOST_TRIALS = 200;

export const evolveCosts: Command = {
  name: "evolve costs",
  places: [],
  options: { limit: { type: "string" } },
  summary: "what the harness has spent on changing itself, and what that saves",
  help: `  --limit N       so many of its trials, the newest first (${TRIALS})
A saving is what the conversations with the new version surely used less, for each task. As long as it can be chance it is 0.
After a month that has cost more than it saved, no trial begins by itself. That ends when the last 30 days have saved more than they cost and
the last finished month is not below zero any more, or when you say so (${BRAND.command} evolve go-on).`,
  async run(invocation) {
    const { given, io, output, kernel, look } = invocation;
    const limit = numberOf(given, "limit") ?? TRIALS;
    if (limit < 1 || limit > MOST_TRIALS) throw new UsageError(`--limit takes 1 to ${MOST_TRIALS}`);
    const system = await kernel.system();
    const told = await system.call("promotion.accounts", { limit });
    const ids = new Set(told.accounts.map((one) => one.candidate_id));
    const changes: AnyChange[] = [];
    for await (const one of allChanges(system)) {
      if (ids.has(idOf(one))) changes.push(one);
      if (changes.length === ids.size) break;
    }
    output.result(told, () => accountsText(told, changes, languageOf(io.env), look));
    return EXIT.success;
  },
};

export const evolveGoOn: Command = {
  name: "evolve go-on",
  places: ["CASE?"],
  options: YES,
  summary: "let the harness try changes again after a month that did not pay",
  help: `With the ID of a CASE only that one gets a trial, once, and the pause stays for the rest.
${YES_HELP}`,
  async run(invocation) {
    const { given, output, kernel, look } = invocation;
    const words = wordsFor(invocation);
    const cluster_id = given.places[0] ?? null;
    const owner = await kernel.owner();
    if (cluster_id === null) {
      const { pause } = await owner.call("promotion.accounts", { limit: 1 });
      // Nothing waits, so there is nothing to ask.
      if (pause === null) {
        output.result({ ended: null }, () => words.notPaused);
        return EXIT.success;
      }
    }
    const [shown, question] =
      cluster_id === null
        ? [`! ${words.paused}\n${words.trialsAgain}`, words.askGoOn]
        : [words.goesOnOne(oneLine(cluster_id, 200)), words.askGoOnOne];
    await mustAgree(invocation, wrapped(shown, look.width), question, words);
    const done = await owner.call("promotion.go_on", { command_id: randomUUID(), cluster_id });
    output.result(done, () => {
      if (cluster_id !== null) return look.good(words.mayTryOne(cluster_id));
      return done.ended === null ? words.notPaused : look.good(words.mayTry);
    });
    return EXIT.success;
  },
};

export const EVOLVING: readonly Command[] = [
  undo,
  restore,
  evolve,
  evolveOn,
  evolveOff,
  evolveAuto,
  evolveShow,
  evolveProve,
  evolveApprove,
  evolveReject,
  evolveKeep,
  evolveRelease,
  evolveCosts,
  evolveGoOn,
  evolveSwitches,
];

/** For `history`: the newest ones. */
export async function newest(
  system: Pick<KernelClient, "call">,
  limit: number,
  isShown: (status: Status) => boolean,
) {
  const found = [];
  for await (const one of allChanges(system)) {
    if (isShown(standingOf(one))) found.push(one);
    if (found.length === limit) break;
  }
  return found;
}
