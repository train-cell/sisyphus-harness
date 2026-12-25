"""Private families: a fault in one TypeScript function that takes values and returns one."""

from __future__ import annotations

from harness_eval.drafts import Draft
from kit import UNDEFINED, Draw, code_task, shown

# ---------- numbers that are sorted as if they were texts ----------

MEDIAN = """// The middle of the %things% of %feature%.
export function %name%(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[half];
  return (sorted[half - 1] + sorted[half]) / 2;
}
"""


def middle_value(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "numbers-sorted-as-text")
    small, large = draw.number("small", 3, 9), draw.number("large", 100, 190)
    between = draw.number("between", 20, 80)
    odd = [large, small, between]
    even = [large, small, between, large + 11]

    def right(values: list[int]) -> float:
        ordered, half = sorted(values), len(values) // 2
        return ordered[half] if len(values) % 2 else (ordered[half - 1] + ordered[half]) / 2

    lists = {
        "three values": odd,
        "four values": even,
        "five values, some below zero": [-small, -large, 0, between, -between],
        "four equal values": [small] * 4,
        "one value": [between],
        "two values in falling order": [large, small],
        "two values with an odd sum": [between + 1, between],
        "six values of one to four digits": [1000, 9, 80, 700, 10, 200],
        "a value three times": [5, 100, 5, 30, 5],
    }
    return code_task(
        draw,
        lang="typescript",
        said="en",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("median", "middleOf", "middleValue")),
            "file": f"src/{draw.one_of('file', ('median', 'middle', 'measure'))}.ts",
            "feature": draw.word("feature"),
            "things": draw.one_of("things", ("times", "widths", "weights", "distances")),
            "odd": shown(odd),
            "even": shown(even),
            "of_odd": right(odd),
            "of_even": shown(right(even)).removesuffix(".0"),
        },
        prompt="""`%name%` in %file% returns the middle value of some %things%: the one in the
middle when they are put in the order of their size, or the mean of the two in the middle when there
is an even number of them. Without any value it returns `undefined`. So %odd% gives %of_odd% and
%even% gives %of_even%. For some lists the result is wrong at the moment, or the list of the caller
looks different afterwards, which must not happen either. Fix %file% and nothing else.""",
        good={"%file%": MEDIAN},
        imports='import { %name% } from "./%file%";',
        seen=("one value", "%name%([4])", "4"),
        helpers="""
function listAfterTheCall(values: number[]): number[] {
  %name%(values);
  return values;
}
""",
        calls={
            **{name: (f"%name%({shown(values)})", right(values)) for name, values in lists.items()},
            "no values": ("%name%([])", UNDEFINED),
            "the list after the call": (f"listAfterTheCall({shown(even)})", even),
        },
        plant=("as-text", "in-place", "upper-one"),
        wrongs={
            "as-text": ("sorts the numbers as texts", ".sort((a, b) => a - b)", ".sort()"),
            "in-place": ("sorts the list of the caller", "[...values].sort", "values.sort"),
            "upper-one": (
                "takes the upper one of two in the middle",
                "  if (sorted.length % 2 === 1) return sorted[half];\n"
                "  return (sorted[half - 1] + sorted[half]) / 2;",
                "  return sorted[half];",
            ),
            "one-too-high": (
                "takes the two values above the middle",
                "(sorted[half - 1] + sorted[half])",
                "(sorted[half] + sorted[half + 1])",
            ),
            "mean": (
                "returns the mean of all values",
                "  const half",
                "  if (sorted.length > 4) return sorted.reduce((a, b) => a + b) / sorted.length;\n"
                "  const half",
            ),
            "whole-numbers": (
                "cuts off the half",
                "return (sorted[half - 1] + sorted[half]) / 2",
                "return Math.floor((sorted[half - 1] + sorted[half]) / 2)",
            ),
            "zero": ("returns 0 for no values", "return undefined;", "return 0;"),
            "by-distance-to-zero": (
                "leaves the sign out when it compares",
                "(a, b) => a - b",
                "(a, b) => Math.abs(a) - Math.abs(b)",
            ),
        },
    )


# ---------- a zero and an empty text are values too ----------

OPTIONS = """// Οι ρυθμίσεις της εξαγωγής για %feature%, μαζί με όσες δεν έδωσε κανείς.
export interface Options {
  %count%?: number;
  %text%?: string;
  %switch%?: boolean;
}

export function %name%(given: Options): Required<Options> {
  return {
    %count%: given.%count% ?? %number%,
    %text%: given.%text% ?? "%letters%",
    %switch%: given.%switch% ?? true,
  };
}
"""


def zero_counts(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "zero-is-a-value-greek")
    count = draw.one_of("count", ("margin", "indent", "delay", "copies"))
    text = draw.one_of("text", ("prefix", "suffix", "header"))
    switch = draw.one_of("switch", ("numbered", "rounded", "compact"))
    number, letters = draw.number("number", 2, 40), draw.word("letters", 4)

    def right(**given: object) -> dict[str, object]:
        return {count: number, text: letters, switch: True} | given

    many = draw.number("many", 41, 90)
    whole = {count: many, text: "αβγ", switch: False}
    calls: dict[str, tuple[str, object]] = {
        "nothing given": ("%name%({})", right()),
        "zero": (f"%name%({{ {count}: 0 }})", right(**{count: 0})),
        "an empty text": (f'%name%({{ {text}: "" }})', right(**{text: ""})),
        "off": (f"%name%({{ {switch}: false }})", right(**{switch: False})),
        "on": (f"%name%({{ {switch}: true }})", right()),
        "all three": (f"%name%({shown(whole)})", whole),
        "all three undefined": (
            f"%name%({{ {count}: undefined, {text}: undefined, {switch}: undefined }})",
            right(),
        ),
        "a number below zero": (f"%name%({{ {count}: -{many} }})", right(**{count: -many})),
    }
    return code_task(
        draw,
        lang="typescript",
        said="el",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("fullOptions", "readOptions", "withDefaults")),
            "feature": draw.word("feature"),
            "count": count,
            "text": text,
            "switch": switch,
            "number": number,
            "letters": letters,
        },
        prompt="""Η `%name%` στο `src/options.ts` συμπληρώνει τις ρυθμίσεις που δεν έδωσε κανείς:
`%count%` %number%, `%text%` `"%letters%"` και `%switch%` `true`. Συμπληρώνει μόνο ό,τι λείπει ή
είναι `undefined`. Ό,τι έδωσε ο χρήστης μένει όπως το έδωσε, και αυτό δεν γίνεται τώρα για όλες τις
τιμές. Διόρθωσε μόνο το `src/options.ts`, και κράτα τα ονόματα και τους τύπους.""",
        good={"src/options.ts": OPTIONS},
        imports='import { %name% } from "./src/options.ts";',
        seen=(
            "all options are given",
            f"%name%({shown(whole)})",
            shown(whole),
        ),
        calls=calls,
        plant=("number-lost", "text-lost", "switch-lost", "undefined-wins"),
        wrongs={
            "number-lost": (
                "takes a zero for a missing number",
                "given.%count% ?? %number%",
                "given.%count% || %number%",
            ),
            "text-lost": (
                "takes an empty text for a missing one",
                'given.%text% ?? "%letters%"',
                'given.%text% || "%letters%"',
            ),
            "switch-lost": (
                "cannot be switched off",
                "given.%switch% ?? true",
                "given.%switch% || true",
            ),
            "undefined-wins": (
                "lets a field that is undefined win",
                "given.%switch% ?? true,\n",
                "true,\n    ...given,\n",
            ),
            "off-by-itself": (
                "takes the wrong value for a missing switch",
                "given.%switch% ?? true",
                "given.%switch% ?? false",
            ),
            "always-the-same": (
                "leaves out the text that was given",
                'given.%text% ?? "%letters%"',
                '"%letters%"',
            ),
            "only-above-zero": (
                "takes only numbers above zero",
                "given.%count% ?? %number%",
                "(given.%count% ?? 0) > 0 ? given.%count% : %number%",
            ),
        },
    )
