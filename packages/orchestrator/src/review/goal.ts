/**
 * The end condition of a person as a list of checks (plan §7.6): "tests first and a model second". A part that says a command, the tests or a
 * file becomes a fixed check. Only what is left over is judged by a model, last, and what that one says is an opinion. Each part has a state of
 * its own, and the condition is met when all of them hold.
 */
import type { AcceptanceCheck } from "@harness/runtime";
import { oneLine } from "@harness/tools";

/** The check that a model decides. Of several each one has a number after it, and one question asks for all of them. */
export const OPINION = "goal-opinion";
export const isOpinion = (check_id: string): boolean =>
  check_id === OPINION || check_id.startsWith(`${OPINION}-`);
/** So many parts have a state of their own. Whoever writes more of them gets one answer for all. */
const MOST_OPINIONS = 8;
export const GOAL_TESTS = "goal-tests";

const PASSES =
  "(?:passes|pass|succeeds|succeed|is green|are green|is clean|works|runs|exits (?:with )?0|περνάει|περνά|περνούν|περνάνε|πετυχαίνει|πετυχαίνουν|είναι πράσιν[οα]|τρέχει|δουλεύει|βγάζει 0)";
const COMMAND = new RegExp(`^(?:the command |η εντολή |το )?\`([^\`]+)\`(?: ${PASSES})?$`, "iu");
/** Commands that nobody takes for a sentence, so they need no backquotes. `make`, `go` and `yarn` alone are words too. */
const RUNS = [
  "(?:pytest|tox)(?: [^\\n]+?)??",
  "(?:npm|pnpm|yarn|bun) (?:test|(?:run|exec) [^\\n]+?)",
  "(?:npx|uv run) [^\\n]+?",
  "(?:cargo|go|dotnet) (?:test|build|check|vet|clippy)(?: [^\\n]+?)??",
  "python3? (?:-m [^\\n]+?|[^\\s]+\\.py(?: [^\\n]+?)??)",
].join("|");
/** Between the command and what it does. They are no arguments of it. */
const FILLS =
  "(?:still|now|also|again|always|finally|must|should|has to|will|ακόμα|ακόμη|πάλι|τώρα|πάντα|επίσης|πρέπει να)";
const PLAIN_COMMAND = new RegExp(
  `^(?:the command |η εντολή |το )?(${RUNS})(?: ${FILLS})* ${PASSES}$`,
  "u",
);
/** With one of these among its words it is a sentence about a command, and the model reads that. In backquotes everything is the command. */
const OF_A_SENTENCE =
  /(?<=\s)(?:for|of|the|a|an|in|on|from|with|without|when|suite|does|do|not|never|no|για|του|της|των|τον|την|στο|στη|στην|στα|με|χωρίς|όταν|δεν)(?=\s|$)/u;
const TESTS = new RegExp(
  `^(?:(?:all|the|all the|all of the|όλα τα|όλες οι|τα|οι) )?(?:tests?|test suite|τεστ|δοκιμές)(?: of the project| του έργου)? ${PASSES}$`,
  "iu",
);
const PASSING_TESTS =
  /^(?:να )?(?:περνάνε|περνούν|περάσουν|πετύχουν) (?:όλα )?(?:τα )?(?:tests?|τεστ)$/iu;
const PATH = "`?([\\p{L}\\p{N}_.@-]+(?:/[\\p{L}\\p{N}_.@-]+)*(?:\\.[\\p{L}\\p{N}]+|/))`?";
const FILE = new RegExp(
  `^(?:the (?:file|folder) |το αρχείο |ο φάκελος )?${PATH} (?:exists|is there|υπάρχει)$`,
  "iu",
);
const THERE_IS = new RegExp(
  `^(?:there is |υπάρχει |να υπάρχει )(?:a file |the file |το αρχείο |ένα αρχείο )?${PATH}$`,
  "iu",
);
/** Where one part of a condition ends. A sign within a command or a path is no end. */
const BETWEEN =
  /\s*(?:[;\n]|(?<![./])\.(?=\s|$)|,(?:\s+(?:and|και)(?=\s))?(?=\s)|\s(?:and|και)\s)\s*/iu;

/** A command that speaks of tests is one, also when no file of the project says so. */
const OF_TESTS = /test|spec|check/i;
/** Stands for a part that is kept whole. */
const SIGN = "\u0001";

/** The condition is about tests, and nobody knows how they are run. To leave them out would make it easier than it is. */
export class UnknownTests extends Error {
  constructor() {
    super("nobody knows the command for the tests of this project");
    this.name = "UnknownTests";
  }
}

export interface GoalParts {
  readonly commands: readonly string[];
  readonly files: readonly string[];
  /** The condition speaks of the tests of the project. */
  readonly wantsTests: boolean;
  /** What no fixed check covers, in the words of the person. */
  readonly open: readonly string[];
}

/** Splits the condition. A part counts as covered only when a pattern fits all of it, so "the tests pass on Windows" is not. */
export function partsOf(condition: string): GoalParts {
  const commands: string[] = [];
  const files: string[] = [];
  const open: string[] = [];
  let wantsTests = false;
  for (const part of split(condition)) {
    const plain = PLAIN_COMMAND.exec(part)?.[1] ?? "";
    const isPlain = plain !== "" && !OF_A_SENTENCE.test(plain);
    const command = isPlain ? plain : COMMAND.exec(part)?.[1];
    const file = (FILE.exec(part) ?? THERE_IS.exec(part))?.[1];
    if (TESTS.test(part) || PASSING_TESTS.test(part)) wantsTests = true;
    else if (file !== undefined) files.push(file);
    // One word in backticks alone can be the name of a function, so it has to say that it passes.
    else if (command !== undefined && (command.includes(" ") || !part.endsWith("`")))
      commands.push(command);
    else open.push(part);
  }
  return { commands: [...new Set(commands)], files: [...new Set(files)], wantsTests, open };
}

/** Commands and names in backticks stay whole, whatever stands in them. */
function split(condition: string): string[] {
  const kept: string[] = [];
  const text = condition
    .replaceAll(SIGN, "")
    .replace(/`[^`\n]*`/g, (quoted) => `${SIGN}${kept.push(quoted) - 1}${SIGN}`);
  return text
    .normalize("NFC")
    .split(BETWEEN)
    .map((part) =>
      // biome-ignore lint/suspicious/noControlCharactersInRegex: the sign that stands for a kept part, and no text has it
      part.replace(/\u0001(\d+)\u0001/g, (_, at) => kept[Number(at)] ?? "").trim(),
    )
    .filter((part) => part !== "");
}

/**
 * The checks of a condition, the cheap and certain ones first. The tests of the project are always among them when there are any: whatever
 * else is reached, it does not count while they fail. When no file names them, a command of the person about tests takes their place.
 */
export function goalChecks(condition: string, tests: string | null): AcceptanceCheck[] {
  const { commands, files, open, wantsTests } = partsOf(condition);
  if (wantsTests && tests === null) throw new UnknownTests();
  const fixed = files.map((file, at) => ({
    ...{ check_id: `goal-file-${at + 1}`, kind: "file" as const, target: file },
    description: `${oneLine(file, 200)} is there`,
  }));
  const named = commands
    .filter((command) => command !== tests)
    .map((command, at) => ({
      ...{ check_id: `goal-command-${at + 1}`, target: command },
      kind: tests === null && OF_TESTS.test(command) ? ("test" as const) : ("command" as const),
      description: "The command that you have named passes",
    }));
  // Whatever runs after the tests could change them unseen.
  const isOfTests = ({ kind }: { kind: string }) => kind === "test";
  const inOrder = [...named.filter((one) => !isOfTests(one)), ...named.filter(isOfTests)];
  const own =
    tests === null
      ? []
      : [
          {
            ...{ check_id: GOAL_TESTS, kind: "test" as const, target: tests },
            description:
              "The tests of the project pass, and nobody has changed the ones that were there",
          },
        ];
  const isEach = open.length > 1 && open.length <= MOST_OPINIONS;
  // Between two parts stood at least one sign, so all of them are never longer than the condition and nothing has to be cut.
  const parts = isEach || open.length === 0 ? open : [open.join("\n")];
  const left = parts.map((part, at) => ({
    ...{ check_id: isEach ? `${OPINION}-${at + 1}` : OPINION, kind: "model" as const },
    target: part.toWellFormed(),
    description: isEach
      ? "A model that has not done the work finds this part of your condition met"
      : "A model that has not done the work finds the rest of your condition met",
  }));
  return [...fixed, ...inOrder, ...own, ...left].map((check) => ({ ...check, required: true }));
}
