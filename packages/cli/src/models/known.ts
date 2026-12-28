/**
 * Providers on the internet that one can add by name (plan H8: "Add opt-in Anthropic, OpenAI, Gemini and OpenRouter adapters separately").
 * Nothing is set up before the owner adds one, and no price stands here: a price gets old, and a wrong one breaks the limit of money.
 * The addresses and pages were opened on 2026-12-26.
 */
import type { Dialect } from "./settings.ts";

export interface KnownProvider {
  readonly id: string;
  readonly dialect: Dialect;
  readonly base_url: string;
  /** The name of the secret that is offered for its key. */
  readonly secret: string;
  /** Where it says what its models cost. */
  readonly prices: string;
  /**
   * Whether its second form, `/v1/responses` (`--form responses`), is offered under this name. Only OpenAI has one: its guide says that some models take tools only
   * there (GPT-6 Astra, GPT-6.1 Sol). Nobody else is offered it.
   */
  readonly responses: boolean;
}

export const KNOWN_PROVIDERS: readonly KnownProvider[] = [
  {
    id: "openai",
    dialect: "openai",
    base_url: "https://api.openai.com/v1",
    secret: "openai-key",
    prices: "https://platform.openai.com/docs/pricing",
    responses: true,
  },
  {
    id: "anthropic",
    dialect: "anthropic",
    base_url: "https://api.anthropic.com",
    secret: "anthropic-key",
    prices: "https://platform.claude.com/docs/en/about-claude/pricing",
    responses: false,
  },
  {
    id: "gemini",
    dialect: "openai",
    base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
    secret: "gemini-key",
    prices: "https://ai.google.dev/gemini-api/docs/pricing",
    responses: false,
  },
  {
    id: "openrouter",
    dialect: "openai",
    base_url: "https://openrouter.ai/api/v1",
    secret: "openrouter-key",
    prices: "https://openrouter.ai/models",
    responses: false,
  },
];
