/** What a hook of a test does. It is the text of a real script, because a hook is a program and sees nothing of the test. */

/** Statements of JavaScript, with `input`, `say` and `out` around them. */
export type Act = string;

const HEAD = `import { readFileSync } from "node:fs";
const input = JSON.parse(readFileSync(0, "utf8"));
const out = (text) => process.stdout.write(text);
const say = (answer) => out(JSON.stringify(answer));
`;
const NAME = /^\/\/ hook (\S+)$/m;

/**
 * A program of the system in the place of a script. The owner has allowed it by hand and has not said that it only reads, so the kernel writes
 * down an effect for it, as for each command that could change something.
 */
export const program = (id: string, work = "sleep 60;"): readonly string[] => [
  ...["/usr/bin/perl", "-e", work, `// hook ${id}`],
];
/** What such a program does when it hears no signal. */
export const deafWork = (name: string): string =>
  `$SIG{$_} = "IGNORE" for qw(TERM INT HUP); $0 = "${name}"; sleep 60;`;

/** The script of a hook. It begins with the name of its hook, so that somebody who watches knows which one was started. */
export const scriptOf = (id: string, act: Act): string => `// hook ${id}\n${HEAD}${act}\n`;
export const nameIn = (words: readonly string[]): string => NAME.exec(words.join("\n"))?.[1] ?? "?";

/** An answer as it is, also one that is wrong. */
export const say = (answer: unknown): Act => `say(${JSON.stringify(answer)});`;
/** A text as it is. */
export const out = (text: string): Act => `out(${JSON.stringify(text)});`;

export const allow = (): Act => say({ action: "allow", reason: "εντάξει" });
export const log = (reason: string): Act => say({ action: "log", reason });
export const deny = (reason = "όχι"): Act => say({ action: "deny", reason });
export const ask = (reason = "ρώτα"): Act => say({ action: "ask", reason });
export const modify = (changed_arguments: unknown, reason = "μικρότερο"): Act =>
  say({ action: "modify", reason, changed_arguments });

/** Never answers, and goes when it is told to. */
export const waits = (): Act => "setInterval(() => {}, 1_000);";
/**
 * Never answers and hears no signal, so the kernel has to kill it. When it no longer hears, its process has this name, and only then a test
 * may tell it to stop.
 */
export const deaf = (name: string): Act =>
  `for (const one of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(one, () => {});
process.title = ${JSON.stringify(name)};
${waits()}`;
