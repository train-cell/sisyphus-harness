/**
 * What the owner reads before an external worker is switched on (plan §8.6): where the words go, what the public pages of its maker said about
 * such a start, and what does not work yet. It is a summary in our words, made on one day. The pages count, and whoever agrees agrees to
 * them. When this text changes, its day changes too, and the owner is asked again.
 */
import type { ExternalName } from "./workers.ts";

/** The day on which the pages were read, `YYYY-MM-DD`. */
export const TERMS_READ = "2026-12-24";

export interface Terms {
  readonly says: readonly string[];
  readonly pages: readonly string[];
}

export const TERMS: Readonly<Record<ExternalName, Terms>> = {
  claude: {
    says: [
      "Claude Code has to be the program that Anthropic publishes, unchanged, and none of its ways to sign in may be taken away.",
      "Each person signs in by themselves, in the program itself. No other program may offer that sign-in, send requests with the plan of its users, or collect, keep or pass on their keys and tokens. Signing in to the unchanged program with your own plan is not ruled out.",
      "The limits of the personal plans are made for ordinary use by one person. A start without a screen (claude -p) counts against the plan too. For programs of others Anthropic prefers an API key, and it may count their use as extra usage that costs money.",
      "Whoever offers the program to others in a product of theirs needs the commercial terms.",
    ],
    pages: [
      "https://code.claude.com/docs/en/legal-and-compliance",
      "https://support.claude.com/en/articles/13189465-log-in-to-your-claude-account",
      "https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan",
    ],
  },
  codex: {
    says: [
      "OpenAI describes how another program talks to codex app-server. The person signs in with a ChatGPT plan or an API key.",
      "For work that runs by itself OpenAI recommends an API key, which is paid for by use and not by the plan.",
      "The terms of use forbid to take data or output out of the services automatically or by a program, to go around limits, and to let somebody else use your account. They do not say whether a start of Codex by another program on your own computer is meant by that. Nobody has answered this for you.",
    ],
    pages: [
      "https://learn.chatgpt.com/docs/app-server",
      "https://learn.chatgpt.com/docs/auth",
      "https://openai.com/policies/eu-terms-of-use/",
      "https://openai.com/policies/row-terms-of-use/",
    ],
  },
};

/** Why the program of the maker does not get far today. It is said before a yes, and again before each task that wants it. */
export const NOT_YET =
  "A command in the sandbox has no network and does not see your home folder. So the real program can reach neither its servers nor its own sign-in, and its part goes to an agent of ours. It would need walls that let in both, for this program alone, and nobody has built them.";
