/** `doctor`: what works here, what is missing, and the next step for each (plan H12). */
import { BRAND } from "@harness/protocol";
import type { Command } from "../command.ts";
import { type Finding, findingsOf, type State } from "../doctor/checks.ts";
import { EXIT } from "../exit.ts";
import { cells, type Look, wrapped } from "../show/look.ts";

export const doctor: Command = {
  name: "doctor",
  places: [],
  options: { "no-servers": { type: "boolean" } },
  summary: "what works here, what is missing, and the next step",
  help: `Looks and changes nothing. No key is sent and no model is started.

  --no-servers   do not ask the model servers of this computer for their list`,
  async run({ given, io, output, kernel, look }) {
    const findings = await findingsOf({
      env: io.env,
      kernel,
      signal: io.interrupted,
      asksServers: given.options["no-servers"] !== true,
    });
    const isReady = findings.every(({ state }) => state !== "missing");
    output.result({ is_ready: isReady, checks: findings }, () => text(findings, isReady, look));
    return isReady ? EXIT.success : EXIT.unavailable;
  },
};

const SIGN: Readonly<Record<State, string>> = { ok: "✓", limited: "!", missing: "✗" };

function text(findings: readonly Finding[], isReady: boolean, look: Look): string {
  const longest = Math.max(...findings.map(({ name }) => cells(name)));
  const isNarrow = look.width < 60;
  const lines = findings.flatMap(({ name, state, says, next }) => {
    const paint = { ok: look.good, limited: look.warn, missing: look.bad }[state];
    const before = " ".repeat(isNarrow ? 4 : longest + 4);
    const body = wrapped(says, look.width, before);
    const first = `${paint(SIGN[state])} ${name}`;
    return [
      ...(isNarrow
        ? [first, body]
        : [`${first}${" ".repeat(longest - cells(name) + 2)}${body.trimStart()}`]),
      ...(next === undefined ? [] : [look.quiet(wrapped(`→ ${next}`, look.width, before))]),
    ];
  });
  const end = isReady
    ? `Ready. Without a model: ${BRAND.command} demo --offline`
    : "Not ready: do the steps with ✗ first.";
  return [...lines, "", end].join("\n");
}
