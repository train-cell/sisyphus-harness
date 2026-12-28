/**
 * An example of an adapter for a new provider, to copy. This one speaks the form of OpenAI, so the adapter of the program does all the work.
 * A provider with a form of its own returns its own `ProviderAdapter` here (`packages/runtime/src/providers/types.ts` says what each part
 * promises), and `docs/guides/PROVIDERS.md` has the list of what it is asked for. This command says yes or no, without a key:
 *
 *   ADAPTER=templates/provider/adapter.ts pnpm exec vitest run packages/runtime/test/providers/new-provider.test.ts
 */
import { openAiCompatible } from "../../packages/runtime/src/providers/adapter.ts";
import type { ModelInfo, ProviderAdapter } from "../../packages/runtime/src/providers/types.ts";

/** The form of the played server that the adapter is tried against: `openai` or `anthropic`. */
export const form = "openai";

/** `url` is where the server is: `http://127.0.0.1:PORT`, without a path. The key never comes here: the kernel adds it. */
export function adapterTo(url: string, models: readonly ModelInfo[]): ProviderAdapter {
  return openAiCompatible({ id: "example", baseUrl: `${url}/v1`, models });
}
