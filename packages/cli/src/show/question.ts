/** A question of the kernel to a person: exactly what would happen after a yes (plan H12). */
import type { ApprovalQuestion } from "@harness/protocol";
import { visible } from "@harness/tools/text";
import { duration, type Look, localTime, wrapped } from "./look.ts";

type Values = { readonly [name: string]: unknown };

export function questionText({ approval, short_code }: ApprovalQuestion, look: Look): string {
  const payload = approval.payload as Values;
  const request = (payload.request ?? {}) as Values;
  const command = request.command as { argv?: string[]; shell?: string } | undefined;
  const lines: (readonly [string, string])[] = [
    ["what", approval.summary],
    // The whole command, not only the beginning that the summary has.
    ...(command === undefined ? [] : [["command", commandText(command)] as const]),
    ["where", folderOf(approval.target, request)],
    ["may use", approval.scopes.map(textOfScope).join(", ")],
    ...openedOf(payload.sandbox as Values | undefined),
    ...(typeof payload.wall_ms === "number"
      ? [["at most", duration(payload.wall_ms)] as const]
      : []),
    [
      "asked by",
      `${approval.issuer.kind}${approval.run_id === undefined ? "" : `, run ${approval.run_id}`}`,
    ],
    ["until", localTime(approval.expires_at_utc)],
  ];
  if (approval.base_revision !== null) lines.push(["commit", approval.base_revision.slice(0, 12)]);
  const body = lines.map(([name, text]) => {
    const [first = "", ...rest] = wrapped(visible(text), look.width - 11).split("\n");
    return [
      `${look.quiet(name.padEnd(9))}${first}`,
      ...rest.map((line) => `         ${line}`),
    ].join("\n");
  });
  return [look.strong(`${short_code}  ${approval.kind.replaceAll("_", " ")}`), ...body].join("\n");
}

export function commandText({ argv, shell }: { argv?: string[]; shell?: string }): string {
  if (shell !== undefined) return shell;
  // With quotes, so that a space inside of a word is not read as the end of it.
  return (argv ?? [])
    .map((word) => (/^[\p{L}\p{N}_./:=@%+,-]+$/u.test(word) ? word : JSON.stringify(word)))
    .join(" ");
}

/** Where it happens. The target is only the project, and a command can ask for another folder, whose name counts from there. */
function folderOf(target: string, { folder }: Values): string {
  if (typeof folder !== "string" || folder === ".") return target;
  return folder.startsWith("/") ? folder : `${target}/${folder}`;
}

/** What the person has opened for commands. The yes is for a command with exactly this. */
export function openedOf(sandbox: Values | undefined): (readonly [string, string])[] {
  const { tools, path } = sandbox ?? {};
  const folders = [tools, path].flatMap((list) => (Array.isArray(list) ? list.map(String) : []));
  return folders.length === 0 ? [] : [["with", [...new Set(folders)].join(", ")]];
}

const textOfScope = (scope: unknown): string =>
  typeof scope === "string" ? scope : JSON.stringify(scope);
