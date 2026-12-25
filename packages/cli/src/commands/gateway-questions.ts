/** `gateway questions` and `gateway answer`: what only you can know about a message that was sent to you (plan §13, H15). */
import { SystemClock } from "@harness/cron";
import {
  answerQuestion,
  type OpenQuestion,
  type OwnerAnswer,
  openQuestions,
} from "@harness/gateways";
import { BRAND } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import type { Command } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { hung } from "../show/look.ts";

const WHY: Readonly<Record<OpenQuestion["reason"], string>> = {
  unsure_delivery: "nobody knows whether this part arrived. Look into the chat",
  refused: "the channel did not take this part",
  malformed: "this message cannot be read any more, so it can only be left out",
};
const ANSWERS: Readonly<Record<OwnerAnswer, string>> = {
  arrived: "it is there, so go on with what comes after it",
  again: "send it once more",
  drop: "leave this message out",
};

export const gatewayQuestions: Command = {
  name: "gateway questions",
  places: [],
  options: {},
  summary: "messages to you of which nobody knows whether they arrived",
  help: `What comes after such a message in the same chat waits until you say what to do: ${BRAND.command} gateway answer ID ANSWER`,
  async run({ output, kernel, look }) {
    const questions = kernel.hasHome
      ? await openQuestions(await kernel.system(), new SystemClock())
      : [];
    output.result({ questions }, () =>
      questions.length === 0
        ? "nothing waits for your answer"
        : questions
            .map(({ outbox_id, reason, channel, begins, index, choices }) =>
              [
                look.strong(outbox_id),
                `  ${channel}, part ${index + 1}: ${oneLine(begins, 100)}`,
                hung(`  ${WHY[reason]}`, look.width),
                look.quiet(`  answer with: ${choices.join(", ")}`),
              ].join("\n"),
            )
            .join("\n"),
    );
    return EXIT.success;
  },
};

export const gatewayAnswer: Command = {
  name: "gateway answer",
  places: ["ID", "ANSWER"],
  options: {},
  summary: "say whether such a message arrived, or what to do with it",
  help: Object.entries(ANSWERS)
    .map(([word, meaning]) => `  ${word.padEnd(8)} ${meaning}`)
    .join("\n"),
  async run({ given, output, kernel, look }) {
    const [id = "", word = ""] = given.places;
    if (!isAnswer(word))
      throw new UsageError(`the answer is ${Object.keys(ANSWERS).join(", ")}, not "${word}"`);
    // The worker of the channel acts on it, now or when it runs again.
    await answerQuestion(await kernel.system(), id, word, new SystemClock());
    output.result({ id, answer: word }, () => look.good(`✓ ${word}: ${ANSWERS[word]}`));
    return EXIT.success;
  },
};

const isAnswer = (word: string): word is OwnerAnswer => Object.hasOwn(ANSWERS, word);
