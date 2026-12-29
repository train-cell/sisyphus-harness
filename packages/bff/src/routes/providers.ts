/**
 * The setup of the person that the command line keeps: the providers and their models (`config/models.json`) and the persona file
 * (`SOUL.md`). The reading and the writing are the command line's own, given as the `site` port. A key is named, never given: the page
 * learns from the kernel only whether the key is set. A change names the digest of what it read, and a file that changed since is not
 * written. The same command gives the same answer; its fingerprint holds digests, never the text.
 */
import { createHash } from "node:crypto";
import type { JsonValue } from "@harness/protocol";
import type { Fields } from "../body.ts";
import { ApiError, badRequest } from "../errors.ts";
import { read } from "../kernel.ts";
import type { Site, SiteModelsWrite, SiteProviderWrite, SiteSoulCount } from "../ports.ts";
import type { KeyView, ProviderView } from "../wire.ts";
import { type App, answer, route, type Server } from "./web.ts";

const DIGEST = /^[0-9a-f]{64}$/;
const LONGEST_ID = 200;
const LONGEST_URL = 2_048;
const MOST_PROVIDERS = 64;
const MOST_MODELS = 256;
const LONGEST_SOUL = 65_536;
/** The most tokens of a persona that a run reads (plan H15, the persona). */
export const SOUL_LIMIT = 1_000;

const digestOf = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** The count in tokens. When nobody can count, a persona is not saved: the limit cannot be kept without the count. */
async function countedSoul(
  server: Server,
  text: string,
): Promise<Extract<SiteSoulCount, { readonly tokens: number }>> {
  const counted = await siteOf(server).soulCount?.(text);
  if (counted === undefined)
    throw new ApiError(503, "ERR_UNAVAILABLE", "the tokens cannot be counted here");
  if (counted.kind === "unavailable") throw new ApiError(503, "ERR_UNAVAILABLE", counted.reason);
  return counted;
}

function siteOf(server: Server): Site {
  const { site } = server.ports;
  if (site === undefined)
    throw new ApiError(
      501,
      "ERR_UNAVAILABLE",
      "this server has no reading of the setup of the person",
    );
  return site;
}

function textOf(value: JsonValue | undefined, what: string, most: number): string {
  if (typeof value !== "string" || value.trim() === "" || [...value].length > most)
    throw badRequest(`${what} has to be a text with 1 to ${most} letters`);
  return value;
}

function nullableTextOf(value: JsonValue | undefined, what: string, most: number): string | null {
  return value === null ? null : textOf(value, what, most);
}

function nullableNumberOf(value: JsonValue | undefined, what: string): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw badRequest(`${what} has to be a whole number of zero or more, or null`);
  return value;
}

function listOf(value: JsonValue | undefined, what: string, most: number): JsonValue[] {
  if (!Array.isArray(value) || value.length > most)
    throw badRequest(`${what} has to be a list of at most ${most} things`);
  return value;
}

function objectOf(
  value: JsonValue,
  what: string,
): { readonly [name: string]: JsonValue | undefined } {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw badRequest(`${what} has to be an object`);
  return value;
}

/** The digest of the file that the page read, or null when there was no file. */
function expectedIn(fields: Fields): string | null {
  const value = fields.expected_revision;
  if (value === null) return null;
  if (typeof value !== "string" || !DIGEST.test(value))
    throw badRequest("expected_revision has to be the digest that the page read, or null");
  return value;
}

/** The models that the page sends: the whole list of providers, so that nothing is changed by accident. */
function writeIn(fields: Fields): SiteModelsWrite {
  const providers = listOf(fields.providers, "providers", MOST_PROVIDERS).map(
    (entry): SiteProviderWrite => {
      const provider = objectOf(entry, "a provider");
      const dialect = provider.dialect;
      if (dialect !== "openai" && dialect !== "openai-responses" && dialect !== "anthropic")
        throw badRequest('dialect has to be "openai", "openai-responses" or "anthropic"');
      const models = listOf(provider.models, "models", MOST_MODELS).map((model) => {
        const row = objectOf(model, "a model");
        return {
          id: textOf(row.id, "a model's id", LONGEST_ID),
          context_window: nullableNumberOf(row.context_window, "context_window"),
          max_output_tokens: nullableNumberOf(row.max_output_tokens, "max_output_tokens"),
        };
      });
      return {
        id: textOf(provider.id, "a provider's id", LONGEST_ID),
        dialect,
        base_url: textOf(provider.base_url, "base_url", LONGEST_URL),
        secret: nullableTextOf(provider.secret, "secret", LONGEST_ID),
        models,
      };
    },
  );
  return { default: nullableTextOf(fields.default, "default", LONGEST_ID), providers };
}

export function providerRoutes(app: App, server: Server): void {
  route(app, server, "GET", "/api/v1/providers", async (c, session) => {
    const view = await siteOf(server).models();
    // The kernel says whether the key is set. Its value is never asked for, and never given.
    const stateOf = async (name: string): Promise<KeyView> => {
      const status = await read(session.kernel, (kernel) =>
        kernel.call("trust.secret_status", { name }),
      );
      return { name, is_set: status.is_set };
    };
    const providers = await Promise.all(
      view.providers.map(
        async (provider): Promise<ProviderView> => ({
          id: provider.id,
          dialect: provider.dialect,
          base_url: provider.base_url,
          key: provider.secret === null ? null : await stateOf(provider.secret),
          more_keys: await Promise.all((provider.more_keys ?? []).map(stateOf)),
          models: provider.models,
        }),
      ),
    );
    const shown = { ...view, providers };
    return answer(c, shown, 200, null, { tells: true });
  });

  route(app, server, "GET", "/api/v1/providers/models", async (c) => {
    const view = await siteOf(server).models();
    return answer(c, {
      items: view.providers.flatMap((provider) =>
        provider.models.map((model) => ({
          ref: `${provider.id}/${model.id}`,
          provider: provider.id,
          model: model.id,
          context_window: model.context_window,
          max_output_tokens: model.max_output_tokens,
          most_tokens_per_picture: model.most_tokens_per_picture,
          efforts: model.efforts,
          priced: model.priced,
        })),
      ),
    });
  });

  route(app, server, "PUT", "/api/v1/providers", async (c, session, input) => {
    const expected = expectedIn(input.fields);
    const next = writeIn(input.fields);
    return answer(
      c,
      await server.commands.once(
        session,
        input.commandId,
        { act: "providers", expected, next_sha256: digestOf(next) },
        "stays",
        async () => {
          const site = siteOf(server);
          const now = await site.models();
          // Another version is refused below for that, whatever is in it.
          if (now.revision === expected) await server.cleaner.mayReplace(now, next);
          const change = await site.changeModels(expected, next);
          if (change.kind === "stale")
            throw new ApiError(
              409,
              "ERR_STALE_BASE",
              "the setup changed since it was read: read it again and send the change on that",
            );
          if (change.kind === "refused") throw badRequest(change.reason);
          return change.models;
        },
      ),
    );
  });

  route(app, server, "GET", "/api/v1/soul", async (c) =>
    answer(c, await siteOf(server).soul(), 200, null, { tells: true }),
  );

  route(app, server, "POST", "/api/v1/soul/count", async (c, _session, input) => {
    const text = input.fields.text;
    if (typeof text !== "string" || Buffer.byteLength(text) > LONGEST_SOUL)
      throw badRequest(`text has to be a text of at most ${LONGEST_SOUL} bytes`);
    const counted = await countedSoul(server, text);
    return answer(c, { ...counted, limit: SOUL_LIMIT });
  });

  route(app, server, "PUT", "/api/v1/soul", async (c, session, input) => {
    const expected = expectedIn(input.fields);
    const text = input.fields.text;
    if (typeof text !== "string" || Buffer.byteLength(text) > LONGEST_SOUL)
      throw badRequest(`text has to be a text of at most ${LONGEST_SOUL} bytes`);
    // The limit is for what a run reads: a persona over it is refused before anything is written.
    const counted = await countedSoul(server, text);
    if (counted.tokens > SOUL_LIMIT)
      throw badRequest(
        `the persona has ${counted.tokens} tokens; at most ${SOUL_LIMIT} are read, so shorten it`,
      );
    return answer(
      c,
      await server.commands.once(
        session,
        input.commandId,
        { act: "soul", expected, text_sha256: digestOf(text) },
        "stays",
        async () => {
          const site = siteOf(server);
          const now = await site.soul();
          // The page can send either of the two texts back, and a secret can be hidden in the one before too.
          if (now.revision === expected) {
            await server.cleaner.mayReplace(now.text, text);
            await server.cleaner.mayBringBack(now.previous ?? "", text);
          }
          const change = await site.writeSoul(expected, text);
          if (change.kind === "stale")
            throw new ApiError(
              409,
              "ERR_STALE_BASE",
              "the persona file changed since it was read: read it again and send the change on that",
            );
          return { text, revision: change.revision };
        },
      ),
    );
  });
}
