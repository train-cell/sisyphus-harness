/**
 * `claude` without its screen (https://code.claude.com/docs/en/headless, read on 2026-12-24). The order is one word of the command, and the
 * answer is one line of JSON.
 *
 * It may change files and run commands without a question of its own, because nobody could answer it and the sandbox of the kernel stands
 * around it. `--bare` is left out: it would take the sign-in of a plan away, and the terms want every way of signing in to stay.
 */
import {
  countIn,
  type ExternalWorker,
  endOfNoise,
  lastObjectIn,
  type Reported,
  speaksOfSignIn,
  type Values,
  valuesIn,
} from "./worker.ts";

const MAY = ["--permission-mode", "acceptEdits", "--allowedTools", "Bash"];

export const claude: ExternalWorker = {
  name: "claude",
  company: "Anthropic",
  provider: "external-claude",
  command: ({ program, order }) => [program, "-p", order, "--output-format", "json", ...MAY],
  read(wrote) {
    const found = lastObjectIn(wrote.stdout);
    if (found?.type !== "result") {
      const noise = endOfNoise(wrote);
      return {
        ...{ text: "", reported: null, wantsSignIn: speaksOfSignIn(noise) },
        trouble: noise === "" ? "it has said nothing" : noise,
      };
    }
    const text = typeof found.result === "string" ? found.result : "";
    // A sign-in that has failed comes as an ordinary result, and only `is_error` tells it from an answer.
    const isTrouble = found.is_error === true;
    return {
      text: isTrouble ? "" : text,
      trouble: isTrouble ? text || String(found.subtype) : null,
      wantsSignIn: isTrouble && speaksOfSignIn(text),
      reported: reportIn(found),
    };
  },
};

function reportIn({ usage, total_cost_usd }: Values): Reported | null {
  const used = valuesIn(usage);
  // The page counts what comes from the cache by itself. A number that is not there is not zero.
  const fresh = countIn(used.input_tokens);
  const cached = ["cache_creation_input_tokens", "cache_read_input_tokens"].map(
    (name) => countIn(used[name]) ?? 0,
  );
  const input_tokens = fresh === null ? null : cached.reduce((sum, one) => sum + one, fresh);
  const report = {
    input_tokens,
    output_tokens: countIn(used.output_tokens),
    cost_usd: countIn(total_cost_usd),
  };
  return Object.values(report).every((one) => one === null) ? null : report;
}
