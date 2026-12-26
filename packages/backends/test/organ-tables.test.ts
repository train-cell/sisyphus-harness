/**
 * The organs of the backends decide the same as the kernel: both read the tables in `evals/contracts/places`. The kernel does so in
 * `crates/harness-trust/tests/places.rs`. An organ starts nothing and reads nothing, so every refusal is tested with its own input.
 */
import { readFileSync } from "node:fs";
import type { KernelAccess } from "@harness/tools";
import { describe, expect, it } from "vitest";
import { type Container, dockerTool, type Remote, sshTool } from "../src/index.ts";

type Values = Record<string, unknown>;
interface Case {
  readonly name: string;
  readonly change: Values;
  readonly refused?: string;
  readonly words?: readonly string[];
}
interface Answer {
  readonly argv: readonly string[];
  readonly teardown?: readonly string[];
  readonly timeout_ms: number;
}

const read = (path: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8"));
const table = (name: string) =>
  read(`evals/contracts/places/${name}.json`) as { base: Values; cases: Case[] };
const stored = read("evals/contracts/places/stored.json") as {
  base: Record<string, Values>;
  cases: (Case & { of: string })[];
};

const merged = (base: Values, change: Values): Values => ({
  ...base,
  ...change,
  place: { ...(base.place as Values), ...(change.place as Values | undefined) },
});

async function answerOf(organ: string, input: Values): Promise<Answer | string> {
  const url = new URL(`../organ/${organ}/entry.mjs`, import.meta.url);
  const { run } = (await import(url.href)) as { run(input: Values): Promise<Answer> };
  return run(input).catch((error: { code?: string }) => error.code ?? String(error));
}

describe.each([
  ["docker", "container"],
  ["ssh", "remote"],
])("the organ %s", (organ, kind) => {
  const { base, cases } = table(kind);
  const places = stored.cases.filter(({ of }) => of === kind);

  it.each(cases.map((one) => [one.name, one] as const))("%s", async (_, one) => {
    const answer = await answerOf(organ, merged(base, one.change));
    expect(typeof answer === "string" ? answer : answer.argv).toEqual(one.refused ?? one.words);
  });

  it.each(places.map((one) => [one.name, one] as const))("a stored place: %s", async (_, one) => {
    const place = { ...stored.base[kind], ...one.change };
    const answer = await answerOf(organ, { ...base, place });
    expect(typeof answer === "string" ? answer : "good").toBe(one.refused ?? "good");
  });

  it("shows the kit cases of the same tables and no others", () => {
    interface OfKit {
      readonly input: Values;
      readonly refuse?: string;
    }
    const kit = read(`packages/backends/organ/${organ}/cases.json`) as Record<string, OfKit[]>;
    const known = [
      ...cases.map(({ change, refused }) => ({ input: merged(base, change), refused })),
      ...places.map(({ change, refused }) => ({
        input: { ...base, place: { ...stored.base[kind], ...change } },
        refused,
      })),
    ];
    for (const { input, refuse } of [...(kit.negative ?? []), ...(kit.positive ?? [])]) {
      expect(known).toContainEqual({ input, refused: refuse });
    }
  });

  it("gives the kit the answers that the kit cases say", async () => {
    const kit = read(`packages/backends/organ/${organ}/cases.json`) as {
      positive: { input: Values; answer: unknown }[];
    };
    expect(kit.positive).toHaveLength(2);
    for (const { input, answer } of kit.positive) {
      expect(await answerOf(organ, input)).toEqual(answer);
    }
  });
});

it("a container of the organ is removed by its name, and its time is the one of the place", async () => {
  const { base } = table("container");
  const { minutes } = base.place as { minutes: number };
  expect(await answerOf("docker", base)).toMatchObject({
    teardown: ["rm", "--force", "--volumes", base.name],
    timeout_ms: minutes * 60_000,
  });
});

/** More of them would be a question to the person that the kernel then refuses. */
it.each([
  ["docker", "container"],
  ["ssh", "remote"],
])("the tool %s takes as many words as its place", async (organ, kind) => {
  const { base } = table(kind);
  const kernel = {} as KernelAccess;
  const place = stored.base[kind];
  const tool =
    organ === "docker"
      ? dockerTool(kernel, [place as unknown as Container])
      : sshTool(kernel, [place as unknown as Remote]);
  const { properties } = tool.parameters as { properties: { command: { maxItems: number } } };
  const words = Array.from({ length: properties.command.maxItems }, () => "x");
  expect(await answerOf(organ, { ...base, argv: words })).toHaveProperty("argv");
  expect(await answerOf(organ, { ...base, argv: [...words, "x"] })).toBe("ERR_COMMAND");
});
