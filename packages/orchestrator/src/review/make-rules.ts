/** What a list of rules for `make` says about tests: the rules, what they are made of, and what decides whether make runs them at all. */

interface Rule {
  readonly needs: Set<string>;
  readonly lines: string[];
  hasSteps: boolean;
}

export interface MakeRules {
  readonly rules: ReadonlyMap<string, Rule>;
  readonly variables: ReadonlyMap<string, readonly string[]>;
  /** Make runs these also when a file with their name is there. */
  readonly phony: ReadonlySet<string>;
  /** Lines about all rules: the shell, errors that count for nothing, rules from other files. */
  readonly around: readonly string[];
}

const VARIABLE = /^ *(?:(?:export|override|unexport) +)*([\w.-]+)\s*(?:\?|\+|!|:{1,3})?=/;
const HEAD = /^([^\s#:=][^:#=]*?)\s*::?(?!=)\s*(.*)$/;
const AROUND =
  /^ *(?:(?:export|override) +)*(?:SHELL|\.SHELLFLAGS|MAKEFLAGS|GNUMAKEFLAGS)\s*[?+!:]*=|^\.(?:IGNORE|RECIPEPREFIX|DEFAULT)\b|^ *[-s]?include\b/;
export const ABOUT_TESTS = /test|check/i;

export function readRules(text: string): MakeRules {
  const rules = new Map<string, Rule>();
  const variables = new Map<string, string[]>();
  const phony = new Set<string>();
  const around: string[] = [];
  let open: Rule[] = [];
  // A line that ends with a stroke goes on in the next one.
  for (const line of text.replace(/\\\r?\n/g, " ").split(/\r?\n/)) {
    if (line.startsWith("\t")) {
      for (const rule of open) {
        rule.lines.push(line.trimEnd());
        rule.hasSteps ||= line.trim() !== "";
      }
      continue;
    }
    if (line.trim() === "" || line.startsWith("#")) continue;
    open = [];
    if (AROUND.test(line)) around.push(line.trim());
    const variable = VARIABLE.exec(line)?.[1];
    if (variable !== undefined) {
      variables.set(variable, [...(variables.get(variable) ?? []), line.trim()]);
      continue;
    }
    const [, names = "", needs = ""] = HEAD.exec(line) ?? [];
    const wanted = needs.split(/[\s;|]+/).filter((name) => name !== "");
    for (const name of names.split(/\s+/).filter((one) => one !== "")) {
      if (name === ".PHONY") for (const one of wanted) phony.add(one);
      const rule = rules.get(name) ?? { needs: new Set(), lines: [], hasSteps: false };
      rules.set(name, rule);
      // Without the names beside it: a neighbour in the same line is no change of this rule.
      rule.lines.push(needs.trim());
      for (const one of wanted) rule.needs.add(one);
      rule.hasSteps ||= needs.includes(";");
      open.push(rule);
    }
  }
  return { rules, variables, phony, around };
}

/**
 * The rules about tests, with their lines. What such a rule needs is how the program is built, and that may change. A rule without steps of
 * its own is only a name for others, so these are the tests.
 */
export function testRules({ rules }: MakeRules): ReadonlyMap<string, readonly string[]> {
  const found = new Map<string, readonly string[]>();
  const add = (name: string) => {
    const rule = rules.get(name);
    if (rule === undefined || found.has(name)) return;
    found.set(name, rule.lines);
    if (!rule.hasSteps) for (const one of rule.needs) add(one);
  };
  for (const name of rules.keys()) if (!name.startsWith(".") && ABOUT_TESTS.test(name)) add(name);
  return found;
}

/** The variables in these lines, and the ones that they are made of. One that nobody has set is there without a line. */
export function variablesOf(
  { variables }: MakeRules,
  lines: readonly string[],
): ReadonlyMap<string, readonly string[]> {
  const found = new Map<string, readonly string[]>();
  const add = (line: string) => {
    for (const [, name = ""] of line.matchAll(/\$[({]([\w.-]+)[)}]/g)) {
      if (found.has(name)) continue;
      const own = variables.get(name) ?? [];
      found.set(name, own);
      own.forEach(add);
    }
  };
  lines.forEach(add);
  return found;
}

/** Make does not run these when a file with their name is there. Left out: a rule that makes this file itself. */
export function stoppedByFile(text: string): readonly string[] {
  const all = readRules(text);
  return [...testRules(all)]
    .filter(([name, lines]) => !all.phony.has(name) && !makesItself(name, lines))
    .map(([name]) => name);
}

const makesItself = (name: string, lines: readonly string[]): boolean =>
  lines.some((line) =>
    line
      .split(/(?:\s-o|>|\btouch)\s*/)
      .slice(1)
      .some((after) => /^\S*/.exec(after)?.[0] === name || after.startsWith("$@")),
  );
