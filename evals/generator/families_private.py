"""The families of the private split, each with its idea in one sentence. The sealed split never
draws from them.

A batch takes them in this order. Greek or mixed ones and the languages of the code take turns, so
that each batch of two or more tasks is at least a third Greek or mixed, as the public suite is.
"""

from __future__ import annotations

from harness_eval.drafts import Families
from kit import Family
from private import (
    first_code,
    first_text,
    python_files,
    python_fixes,
    python_refactors,
    python_state,
    python_texts,
    rust_fixes,
    text_traces,
    typescript_fixes,
)

PRIVATE = (
    Family(
        "backoff-cap-mixed",
        "Waits that grow by a factor up to a cap.",
        first_code.backoff,
    ),
    Family(
        "first-failure-greek",
        "Two logs tell of one request, and its first failure is the cause of the others.",
        text_traces.first_failure,
    ),
    Family(
        "one-more-option",
        "A command gets an option that works together with the others.",
        python_files.new_option,
    ),
    Family(
        "one-loop-for-three-greek",
        "Three functions with the same loop become one that is told the step.",
        python_refactors.one_for_three,
    ),
    Family(
        "missing-value-file",
        "The file that a question is about is not there.",
        first_text.missing,
    ),
    Family(
        "step-lookup-greek",
        "The last step of a table that has begun decides the value.",
        python_fixes.step_lookup,
    ),
    Family(
        "numbers-sorted-as-text",
        "The middle of some numbers is wrong, because they are sorted as texts.",
        typescript_fixes.middle_value,
    ),
    Family(
        "open-over-midnight-greek",
        "A place that closes after midnight is open on both sides of it.",
        python_fixes.over_midnight,
    ),
    Family(
        "checksum-modulus",
        "A sum over all bytes, modulo a number.",
        first_code.checksum,
    ),
    Family(
        "first-separator-greek",
        "Only the first separator of a line separates, and the others belong to the value.",
        python_fixes.first_separator,
    ),
    Family(
        "paging-offset",
        "One page of a list begins or ends in a wrong place.",
        first_code.paging,
    ),
    Family(
        "memory-that-mixes-up-mixed",
        "A cache answers one question with the result of another one.",
        python_state.forgetful_memory,
    ),
    Family(
        "wrap-width",
        "A text is broken into lines at its spaces.",
        first_code.wrap,
    ),
    Family(
        "default-hides-a-mistake-mixed",
        "A default stands in for a value that is wrong, and not only for a missing one.",
        python_state.only_the_missing,
    ),
    Family(
        "tests-that-never-run",
        "Which tests a command really runs, and which only look like tests.",
        text_traces.silent_tests,
    ),
    Family(
        "search-without-accents-greek",
        "A search finds Greek words however somebody types them.",
        python_texts.accents_ignored,
    ),
    Family(
        "zero-is-a-value-greek",
        "A default takes the place of a zero, an empty text or an off.",
        typescript_fixes.zero_counts,
    ),
    Family(
        "shared-between-objects",
        "Objects share a list that each of them should have for itself.",
        python_state.shared_default,
    ),
    Family(
        "cut-between-letters-greek",
        "A text is cut by its bytes and not by its letters.",
        rust_fixes.whole_letters,
    ),
    Family(
        "months-after-a-day",
        "Some months after the 31st, in a month that is too short for it.",
        python_fixes.months_later,
    ),
    Family(
        "changed-for-a-while-mixed",
        "A setting is changed for a block and put back after it, also after an error.",
        python_state.put_back,
    ),
    Family(
        "values-that-come-once",
        "The values come from a generator that can be read only one time.",
        python_fixes.reads_once,
    ),
    Family(
        "same-folder-name-greek",
        "Two folders hold a file of one name, and only one of them is meant.",
        first_text.same_name,
    ),
    Family(
        "settings-inside-settings",
        "The settings of a person are put over others, on every level.",
        python_state.nested_settings,
    ),
    Family(
        "one-more-state-greek",
        "An order can be in one more state, which several tables have to know.",
        python_files.new_state,
    ),
    Family(
        "sum-that-does-not-fit",
        "A sum is larger than the type of its values.",
        rust_fixes.wide_sum,
    ),
    Family(
        "callers-of-a-new-result-greek",
        "A function returns something else than before, and two files still expect the old form.",
        python_files.callers_follow,
    ),
    Family(
        "nested-very-deep",
        "Lists stand in each other deeper than functions can call themselves.",
        python_state.very_deep,
    ),
    Family(
        "mask-code-greek",
        "Everything but the end of a code is covered up.",
        first_code.mask,
    ),
    Family(
        "one-rule-for-two-files",
        "A rule that stands in two files moves into a third one, and both call it.",
        python_refactors.shared_rule,
    ),
    Family(
        "upload-size-greek",
        "A setting is named in the text, and its value stands in a file.",
        first_text.upload,
    ),
    Family(
        "modules-that-import-each-other",
        "Two modules need each other, so neither of them can be imported.",
        python_files.import_circle,
    ),
)
FAMILIES: Families = tuple(family.build for family in PRIVATE)
