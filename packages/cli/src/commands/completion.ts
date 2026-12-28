/**
 * `completion zsh|bash|fish`: a script that completes the commands and the options of this program. It is made from the table of
 * commands at each call, so a new command is in it without a line written by hand. The script goes to standard output: nothing is
 * written into a file of the person's shell (M1.9 f-terminal §8).
 */
import { BRAND } from "@harness/protocol";
import type { Command } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";

export const SHELLS = ["zsh", "bash", "fish"] as const;
export type Shell = (typeof SHELLS)[number];

interface Entry {
  readonly name: string;
  readonly summary: string;
  readonly options: readonly string[];
}
/** The first word of each command, and under it the second words of the commands that have two. */
interface Tree {
  readonly top: readonly Entry[];
  readonly sub: ReadonlyMap<string, readonly Entry[]>;
}

export const completion: Command = {
  name: "completion",
  places: ["SHELL"],
  options: {},
  summary: "a script that completes the commands and their options in zsh, bash or fish",
  help: `  SHELL is zsh, bash or fish. The script goes to standard output and nothing is written anywhere else.
  zsh:   ${BRAND.command} completion zsh > ~/.zfunc/_${BRAND.command}   (with fpath=(~/.zfunc $fpath) before compinit in ~/.zshrc)
  bash:  ${BRAND.command} completion bash > ~/.local/share/bash-completion/completions/${BRAND.command}
  fish:  ${BRAND.command} completion fish > ~/.config/fish/completions/${BRAND.command}.fish`,
  async run({ given, output }): Promise<ExitCode> {
    const [shell, ...more] = given.places;
    if (output.form !== "human")
      throw new UsageError("completion prints a script for a shell, not a value: leave out --json");
    if (more.length > 0 || !SHELLS.includes(shell as Shell))
      throw new UsageError(
        `completion takes zsh, bash or fish${shell === undefined ? "" : `, not "${shell}"`}`,
      );
    // Loaded here, because the table of commands has this command in it.
    const { COMMANDS } = await import("../commands.ts");
    output.text(completionOf(shell as Shell, COMMANDS));
    return EXIT.success;
  },
};

/** The script of one shell for these commands. Hidden commands are not in it. */
export function completionOf(shell: Shell, commands: readonly Command[]): string {
  const tree = treeOf(commands);
  if (shell === "zsh") return zshOf(tree);
  if (shell === "bash") return bashOf(tree);
  return fishOf(tree);
}

function treeOf(commands: readonly Command[]): Tree {
  const shown = commands.filter((command) => command.isHidden !== true);
  const optionsOf = (command: Command) => Object.keys(command.options).map((name) => `--${name}`);
  const top = new Map<string, Entry>();
  const sub = new Map<string, Entry[]>();
  for (const command of shown) {
    const [first = "", second] = command.name.split(" ");
    if (second === undefined) {
      top.set(first, { name: first, summary: command.summary, options: optionsOf(command) });
    } else {
      const under = sub.get(first) ?? [];
      under.push({ name: second, summary: command.summary, options: optionsOf(command) });
      sub.set(first, under);
    }
  }
  // A first word that only has commands with two words is still named, with what they say.
  for (const first of sub.keys())
    if (!top.has(first)) top.set(first, { name: first, summary: `${first} commands`, options: [] });
  const names = [...top.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
  return { top: names, sub };
}

/** One word for a shell, in single quotes that hold whatever is in the text. */
const quoteSh = (text: string): string => `'${text.replace(/'/g, "'\\''")}'`;
const quoteFish = (text: string): string => `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
/** A summary is one line: a line break in it would end the script's own line. */
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

function zshOf(tree: Tree): string {
  const names = tree.top
    .map(
      (entry) => `    ${quoteSh(`${entry.name}:${oneLine(entry.summary).replace(/:/g, "\\:")}`)}`,
    )
    .join("\n");
  const cases = tree.top
    .map((entry) => {
      const subs = tree.sub.get(entry.name);
      if (subs === undefined) return `    ${entry.name}) compadd -- ${entry.options.join(" ")} ;;`;
      const inner = subs
        .map((one) => `          ${one.name}) compadd -- ${one.options.join(" ")} ;;`)
        .join("\n");
      return [
        `    ${entry.name})`,
        `      if (( CURRENT == 3 )); then compadd -- ${subs.map((one) => one.name).join(" ")}`,
        `      else case "$words[3]" in`,
        inner,
        `          *) compadd -- ${entry.options.join(" ")} ;;`,
        "        esac",
        "      fi ;;",
      ].join("\n");
    })
    .join("\n");
  return `#compdef ${BRAND.command}
# Made by \`${BRAND.command} completion zsh\` from the table of commands of the program.
_${BRAND.command}() {
  local -a commands
  commands=(
${names}
  )
  if (( CURRENT == 2 )); then
    _describe -t commands 'command' commands
    return
  fi
  case "$words[2]" in
${cases}
    *) ;;
  esac
}
(( $+functions[compdef] )) && compdef _${BRAND.command} ${BRAND.command}
`;
}

function bashOf(tree: Tree): string {
  const cases = tree.top
    .map((entry) => {
      const subs = tree.sub.get(entry.name);
      if (subs === undefined)
        return `    ${entry.name}) COMPREPLY=( $(compgen -W ${quoteSh(entry.options.join(" "))} -- "$cur") ) ;;`;
      const inner = subs
        .map(
          (one) =>
            `          ${one.name}) COMPREPLY=( $(compgen -W ${quoteSh(one.options.join(" "))} -- "$cur") ) ;;`,
        )
        .join("\n");
      return [
        `    ${entry.name})`,
        `      if (( COMP_CWORD == 2 )); then COMPREPLY=( $(compgen -W ${quoteSh(subs.map((one) => one.name).join(" "))} -- "$cur") )`,
        `      else case "\${COMP_WORDS[2]}" in`,
        inner,
        `          *) COMPREPLY=( $(compgen -W ${quoteSh(entry.options.join(" "))} -- "$cur") ) ;;`,
        "        esac",
        "      fi ;;",
      ].join("\n");
    })
    .join("\n");
  return `# Made by \`${BRAND.command} completion bash\` from the table of commands of the program.
_${BRAND.command}() {
  local cur="\${COMP_WORDS[COMP_CWORD]}"
  COMPREPLY=()
  if (( COMP_CWORD == 1 )); then
    COMPREPLY=( $(compgen -W ${quoteSh(tree.top.map((entry) => entry.name).join(" "))} -- "$cur") )
    return 0
  fi
  case "\${COMP_WORDS[1]}" in
${cases}
    *) ;;
  esac
  return 0
}
complete -F _${BRAND.command} ${BRAND.command}
`;
}

function fishOf(tree: Tree): string {
  const lines: string[] = [
    `# Made by \`${BRAND.command} completion fish\` from the table of commands of the program.`,
  ];
  lines.push(`complete -c ${BRAND.command} -f`);
  for (const entry of tree.top) {
    lines.push(
      `complete -c ${BRAND.command} -n '__fish_use_subcommand' -a ${quoteFish(entry.name)} -d ${quoteFish(oneLine(entry.summary))}`,
    );
    for (const option of entry.options)
      lines.push(
        `complete -c ${BRAND.command} -n ${quoteFish(`__fish_seen_subcommand_from ${entry.name}`)} -l ${option.slice(2)}`,
      );
    for (const one of tree.sub.get(entry.name) ?? []) {
      lines.push(
        `complete -c ${BRAND.command} -n ${quoteFish(`__fish_seen_subcommand_from ${entry.name}`)} -a ${quoteFish(one.name)} -d ${quoteFish(oneLine(one.summary))}`,
      );
      for (const option of one.options)
        lines.push(
          `complete -c ${BRAND.command} -n ${quoteFish(`__fish_seen_subcommand_from ${entry.name}; and __fish_seen_subcommand_from ${one.name}`)} -l ${option.slice(2)}`,
        );
    }
  }
  return `${lines.join("\n")}\n`;
}
