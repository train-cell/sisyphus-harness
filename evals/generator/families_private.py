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
    rust_repairs,
    text_traces,
    typescript_data,
    typescript_files,
    typescript_fixes,
    typescript_state,
    typescript_texts,
    typescript_waits,
)

PRIVATE = (
    Family(
        "zero-is-a-value-greek",
        "A default takes the place of a zero, an empty text or an off.",
        typescript_fixes.zero_counts,
    ),
    Family(
        "one-more-option",
        "A command gets an option that works together with the others.",
        python_files.new_option,
    ),
    Family(
        "check-in-one-place-greek",
        "A check that is written four times becomes one function.",
        typescript_files.check_in_one_place,
    ),
    Family(
        "tests-that-never-run",
        "Which tests a command really runs, and which only look like tests.",
        text_traces.silent_tests,
    ),
    Family(
        "backoff-cap-mixed",
        "Waits that grow by a factor up to a cap.",
        first_code.backoff,
    ),
    Family(
        "missing-value-file",
        "The file that a question is about is not there.",
        first_text.missing,
    ),
    Family(
        "cut-between-letters-greek",
        "A text is cut by its bytes and not by its letters.",
        rust_fixes.whole_letters,
    ),
    Family(
        "numbers-sorted-as-text",
        "The middle of some numbers is wrong, because they are sorted as texts.",
        typescript_fixes.middle_value,
    ),
    Family(
        "step-lookup-greek",
        "The last step of a table that has begun decides the value.",
        python_fixes.step_lookup,
    ),
    Family(
        "values-in-an-address",
        "Values are written behind the question mark of an address.",
        typescript_texts.query_of_values,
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
        "method-without-its-object-mixed",
        "A method is handed over alone and does not know its object any more.",
        typescript_state.lost_object,
    ),
    Family(
        "paging-offset",
        "One page of a list begins or ends in a wrong place.",
        first_code.paging,
    ),
    Family(
        "mask-code-greek",
        "Everything but the end of a code is covered up.",
        first_code.mask,
    ),
    Family(
        "wrap-width",
        "A text is broken into lines at its spaces.",
        first_code.wrap,
    ),
    Family(
        "time-as-people-say-it-greek",
        "A time is read as people say it, with the quarter and the half.",
        typescript_texts.spoken_time,
    ),
    Family(
        "shared-between-objects",
        "Objects share a list that each of them should have for itself.",
        python_state.shared_default,
    ),
    Family(
        "neighbours-at-the-edge-mixed",
        "A field at the edge of a grid has fewer neighbours.",
        rust_repairs.edge_of_a_grid,
    ),
    Family(
        "one-save-after-the-other",
        "Pages are saved one after the other, and the first error ends it.",
        typescript_state.one_by_one,
    ),
    Family(
        "search-without-accents-greek",
        "A search finds Greek words however somebody types them.",
        python_texts.accents_ignored,
    ),
    Family(
        "late-answer-of-an-old-question",
        "The answer to an old question comes after the one to the newest question.",
        typescript_state.late_answer,
    ),
    Family(
        "first-separator-greek",
        "Only the first separator of a line separates, and the others belong to the value.",
        python_fixes.first_separator,
    ),
    Family(
        "sum-that-does-not-fit",
        "A sum is larger than the type of its values.",
        rust_fixes.wide_sum,
    ),
    Family(
        "tree-from-rows-greek",
        "Rows that name the row above them become a tree.",
        typescript_data.tree_of_rows,
    ),
    Family(
        "months-after-a-day",
        "Some months after the 31st, in a month that is too short for it.",
        python_fixes.months_later,
    ),
    Family(
        "lines-from-pieces-greek",
        "A text comes in pieces that end in the middle of a line.",
        typescript_state.lines_from_pieces,
    ),
    Family(
        "one-rule-for-two-files",
        "A rule that stands in two files moves into a third one, and both call it.",
        python_refactors.shared_rule,
    ),
    Family(
        "steps-around-each-other-mixed",
        "Each step lies around the next one and decides whether it runs.",
        typescript_waits.steps_around,
    ),
    Family(
        "value-that-was-moved-away",
        "A value is used after somebody else owns it, so nothing compiles.",
        rust_repairs.moved_away,
    ),
    Family(
        "memory-that-mixes-up-mixed",
        "A cache answers one question with the result of another one.",
        python_state.forgetful_memory,
    ),
    Family(
        "state-changed-in-place",
        "An action has to return a new list and must not change the old one.",
        typescript_state.replaced_state,
    ),
    Family(
        "first-failure-greek",
        "Two logs tell of one request, and its first failure is the cause of the others.",
        text_traces.first_failure,
    ),
    Family(
        "values-that-come-once",
        "The values come from a generator that can be read only one time.",
        python_fixes.reads_once,
    ),
    Family(
        "few-at-the-same-time-mixed",
        "Much work is done with only a few pieces running at a time.",
        typescript_waits.few_at_a_time,
    ),
    Family(
        "settings-inside-settings",
        "The settings of a person are put over others, on every level.",
        python_state.nested_settings,
    ),
    Family(
        "switch-that-is-off-already-greek",
        "Rights are bits, and taking one that is not there changes nothing.",
        rust_repairs.stays_off,
    ),
    Family(
        "name-that-was-meant",
        "A name was typed wrong, and the nearest known one is proposed.",
        typescript_texts.nearest_name,
    ),
    Family(
        "default-hides-a-mistake-mixed",
        "A default stands in for a value that is wrong, and not only for a missing one.",
        python_state.only_the_missing,
    ),
    Family(
        "signs-that-a-page-reads",
        "Signs that mean something in HTML are written out, each of them once.",
        typescript_texts.signs_of_a_page,
    ),
    Family(
        "one-loop-for-three-greek",
        "Three functions with the same loop become one that is told the step.",
        python_refactors.one_for_three,
    ),
    Family(
        "data-from-outside",
        "Data of a stranger is checked field by field, and nothing is believed.",
        typescript_data.checked_input,
    ),
    Family(
        "changed-for-a-while-mixed",
        "A setting is changed for a block and put back after it, also after an error.",
        python_state.put_back,
    ),
    Family(
        "who-has-waited-longer",
        "The most urgent one is next, and among equals the one who came first.",
        rust_repairs.waited_longer,
    ),
    Family(
        "day-as-text-greek",
        "A day becomes a text with two digits, and months count from zero.",
        typescript_texts.day_as_text,
    ),
    Family(
        "nested-very-deep",
        "Lists stand in each other deeper than functions can call themselves.",
        python_state.very_deep,
    ),
    Family(
        "same-folder-name-greek",
        "Two folders hold a file of one name, and only one of them is meant.",
        first_text.same_name,
    ),
    Family(
        "words-after-a-command",
        "The words after a command are options, values and files.",
        typescript_data.words_of_a_command,
    ),
    Family(
        "callers-of-a-new-result-greek",
        "A function returns something else than before, and two files still expect the old form.",
        python_files.callers_follow,
    ),
    Family(
        "times-before-plus",
        "A small calculation in which times comes before plus and minus.",
        rust_repairs.times_before_plus,
    ),
    Family(
        "same-settings-other-order-mixed",
        "Two objects are the same when only the order of their keys differs.",
        typescript_data.same_settings,
    ),
    Family(
        "modules-that-import-each-other",
        "Two modules need each other, so neither of them can be imported.",
        python_files.import_circle,
    ),
    Family(
        "upload-size-greek",
        "A setting is named in the text, and its value stands in a file.",
        first_text.upload,
    ),
    Family(
        "setting-through-three-files",
        "A choice of the caller has to go through three files to where it counts.",
        typescript_files.through_three_files,
    ),
    Family(
        "one-more-state-greek",
        "An order can be in one more state, which several tables have to know.",
        python_files.new_state,
    ),
    Family(
        "new-name-and-the-old-one",
        "A function gets a better name, and the old name goes on working.",
        typescript_files.new_name_old_name,
    ),
    Family(
        "time-before-the-start",
        "Days and minutes are counted also before the start, below zero.",
        rust_repairs.before_the_start,
    ),
)
FAMILIES: Families = tuple(family.build for family in PRIVATE)
