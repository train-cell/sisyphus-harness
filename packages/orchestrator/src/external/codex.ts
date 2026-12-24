/** `codex app-server`, with a small program of ours that speaks with it in the sandbox (`codex-talk.ts`). */
import { readFileSync } from "node:fs";
import { BRAND } from "@harness/protocol";
import {
  countIn,
  type ExternalWorker,
  endOfNoise,
  lastObjectIn,
  type Reported,
  speaksOfSignIn,
  valuesIn,
} from "./worker.ts";

/** A person reads the whole command before it starts. The comments are for those who read the file. */
const TALK = readFileSync(new URL("./codex-talk.ts", import.meta.url), "utf8")
  .split("\n")
  .filter((line) => line !== "" && !/^\s*(?:\/\/|\/\*\*|\*)/.test(line))
  .join("\n");
const NODE = ["--input-type=module-typescript", "-e", TALK, "--"];

export const codex: ExternalWorker = {
  name: "codex",
  company: "OpenAI",
  provider: "external-codex",
  command: ({ program, order, node }) => [node ?? "node", ...NODE, program, order, BRAND.command],
  read(wrote) {
    const found = lastObjectIn(wrote.stdout);
    if (found?.type !== "turn") {
      const noise = endOfNoise(wrote);
      return {
        ...{ text: "", reported: null, wantsSignIn: speaksOfSignIn(noise) },
        trouble: noise === "" ? "it has said nothing" : noise,
      };
    }
    const { says, status, error, usage, asked } = found;
    const { message, codexErrorInfo } = valuesIn(error);
    const isTrouble = status !== "completed";
    const why = typeof message === "string" ? message : `its turn is ${String(status)}`;
    const wantedToken = Array.isArray(asked) && asked.includes(REFRESH);
    return {
      text: typeof says === "string" ? says : "",
      trouble: isTrouble ? why : null,
      wantsSignIn:
        isTrouble &&
        (codexErrorInfo === "unauthorized" ||
          wantedToken ||
          speaksOfSignIn(`${why}\n${endOfNoise(wrote)}`)),
      reported: reportIn(usage),
    };
  },
};

/** With this it asks the program around it for a fresh sign-in. */
const REFRESH = "account/chatgptAuthTokens/refresh";

function reportIn(usage: unknown): Reported | null {
  const used = valuesIn(usage);
  const [input_tokens, output_tokens] = [countIn(used.inputTokens), countIn(used.outputTokens)];
  if (input_tokens === null && output_tokens === null) return null;
  return { input_tokens, output_tokens, cost_usd: null };
}
