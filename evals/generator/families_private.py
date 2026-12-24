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
    python_features,
    python_files,
    python_fixes,
    python_objects,
    python_records,
    python_refactors,
    python_state,
    python_texts,
    rust_features,
    rust_files,
    rust_fixes,
    rust_repairs,
    text_questions,
    text_reading,
    text_traces,
    text_wishes,
    typescript_data,
    typescript_files,
    typescript_fixes,
    typescript_state,
    typescript_texts,
    typescript_waits,
)

PRIVATE = (
    Family(
        "backoff-cap-mixed",
        "Waits that grow by a factor up to a cap.",
        first_code.backoff,
    ),
    Family(
        "values-in-an-address",
        "Values are written behind the question mark of an address.",
        typescript_texts.query_of_values,
    ),
    Family(
        "first-failure-greek",
        "Two logs tell of one request, and its first failure is the cause of the others.",
        text_traces.first_failure,
    ),
    Family(
        "one-rule-for-two-files",
        "A rule that stands in two files moves into a third one, and both call it.",
        python_refactors.shared_rule,
    ),
    Family(
        "function-in-another-file-mixed",
        "A question names the wrong file, and the right one has to be found.",
        text_wishes.in_another_file,
    ),
    Family(
        "patch-that-does-more",
        "A patch says that it only renames, and one of its lines does more.",
        text_reading.more_than_it_says,
    ),
    Family(
        "cut-between-letters-greek",
        "A text is cut by its bytes and not by its letters.",
        rust_fixes.whole_letters,
    ),
    Family(
        "one-more-option",
        "A command gets an option that works together with the others.",
        python_files.new_option,
    ),
    Family(
        "zero-is-a-value-greek",
        "A default takes the place of a zero, an empty text or an off.",
        typescript_fixes.zero_counts,
    ),
    Family(
        "paging-offset",
        "One page of a list begins or ends in a wrong place.",
        first_code.paging,
    ),
    Family(
        "parts-one-at-a-time-greek",
        "Parts are worked out only when somebody asks for the next one.",
        rust_features.one_at_a_time,
    ),
    Family(
        "numbers-sorted-as-text",
        "The middle of some numbers is wrong, because they are sorted as texts.",
        typescript_fixes.middle_value,
    ),
    Family(
        "search-without-accents-greek",
        "A search finds Greek words however somebody types them.",
        python_texts.accents_ignored,
    ),
    Family(
        "checksum-modulus",
        "A sum over all bytes, modulo a number.",
        first_code.checksum,
    ),
    Family(
        "one-more-state-greek",
        "An order can be in one more state, which several tables have to know.",
        python_files.new_state,
    ),
    Family(
        "one-save-after-the-other",
        "Pages are saved one after the other, and the first error ends it.",
        typescript_state.one_by_one,
    ),
    Family(
        "step-lookup-greek",
        "The last step of a table that has begun decides the value.",
        python_fixes.step_lookup,
    ),
    Family(
        "tests-that-never-run",
        "Which tests a command really runs, and which only look like tests.",
        text_traces.silent_tests,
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
        "colour-from-its-digits-greek",
        "A colour is read from three or six digits, and any other text is none.",
        rust_features.colour_of_digits,
    ),
    Family(
        "shared-between-objects",
        "Objects share a list that each of them should have for itself.",
        python_state.shared_default,
    ),
    Family(
        "method-without-its-object-mixed",
        "A method is handed over alone and does not know its object any more.",
        typescript_state.lost_object,
    ),
    Family(
        "data-with-one-sign-missing",
        "A file of data is not valid, and the one missing sign has to be found.",
        text_questions.broken_data,
    ),
    Family(
        "no-cent-is-lost-greek",
        "An amount is shared out by weights, and the cents that are left find a place.",
        python_features.no_cent_is_lost,
    ),
    Family(
        "sum-that-does-not-fit",
        "A sum is larger than the type of its values.",
        rust_fixes.wide_sum,
    ),
    Family(
        "what-changed-between-two-greek",
        "Two states are compared, and each change gets one line.",
        python_records.what_changed,
    ),
    Family(
        "late-answer-of-an-old-question",
        "The answer to an old question comes after the one to the newest question.",
        typescript_state.late_answer,
    ),
    Family(
        "setting-of-many-layers-greek",
        "Several files set one value, and their order says which one counts.",
        text_reading.layers_of_settings,
    ),
    Family(
        "two-on-the-first-place",
        "Names with the same points share a place, and the next place is left out.",
        python_features.shared_places,
    ),
    Family(
        "neighbours-at-the-edge-mixed",
        "A field at the edge of a grid has fewer neighbours.",
        rust_repairs.edge_of_a_grid,
    ),
    Family(
        "state-changed-in-place",
        "An action has to return a new list and must not change the old one.",
        typescript_state.replaced_state,
    ),
    Family(
        "one-question-for-all-mixed",
        "A slow request is made once for all records and not once for each.",
        python_records.one_question,
    ),
    Family(
        "last-line-of-our-own-code",
        "In a trace of two errors, the line where our code called a library is found.",
        text_questions.last_own_line,
    ),
    Family(
        "one-loop-for-three-greek",
        "Three functions with the same loop become one that is told the step.",
        python_refactors.one_for_three,
    ),
    Family(
        "signs-that-a-page-reads",
        "Signs that mean something in HTML are written out, each of them once.",
        typescript_texts.signs_of_a_page,
    ),
    Family(
        "one-function-for-all-types-mixed",
        "A function for numbers becomes one for every type that can be compared.",
        rust_features.any_type,
    ),
    Family(
        "months-after-a-day",
        "Some months after the 31st, in a month that is too short for it.",
        python_fixes.months_later,
    ),
    Family(
        "time-as-people-say-it-greek",
        "A time is read as people say it, with the quarter and the half.",
        typescript_texts.spoken_time,
    ),
    Family(
        "values-that-come-once",
        "The values come from a generator that can be read only one time.",
        python_fixes.reads_once,
    ),
    Family(
        "what-the-code-returns-mixed",
        "A short program has to be followed step by step to its result.",
        text_reading.what_it_returns,
    ),
    Family(
        "value-that-was-moved-away",
        "A value is used after somebody else owns it, so nothing compiles.",
        rust_repairs.moved_away,
    ),
    Family(
        "time-from-outside-mixed",
        "A function takes the time as a parameter and still works without it.",
        python_records.time_from_outside,
    ),
    Family(
        "name-that-was-meant",
        "A name was typed wrong, and the nearest known one is proposed.",
        typescript_texts.nearest_name,
    ),
    Family(
        "open-over-midnight-greek",
        "A place that closes after midnight is open on both sides of it.",
        python_fixes.over_midnight,
    ),
    Family(
        "who-has-waited-longer",
        "The most urgent one is next, and among equals the one who came first.",
        rust_repairs.waited_longer,
    ),
    Family(
        "texts-without-a-translation-greek",
        "The texts of two languages are compared, and some are missing.",
        text_reading.not_translated,
    ),
    Family(
        "settings-inside-settings",
        "The settings of a person are put over others, on every level.",
        python_state.nested_settings,
    ),
    Family(
        "tree-from-rows-greek",
        "Rows that name the row above them become a tree.",
        typescript_data.tree_of_rows,
    ),
    Family(
        "nested-very-deep",
        "Lists stand in each other deeper than functions can call themselves.",
        python_state.very_deep,
    ),
    Family(
        "wish-against-a-rule-mixed",
        "A booking is checked against the rules of a house, and one forbids it.",
        text_wishes.against_a_rule,
    ),
    Family(
        "letters-of-a-column",
        "After the column Z comes AA, and the count has no zero.",
        rust_features.column_letters,
    ),
    Family(
        "lines-from-pieces-greek",
        "A text comes in pieces that end in the middle of a line.",
        typescript_state.lines_from_pieces,
    ),
    Family(
        "sums-on-two-sides",
        "Rows become a table with sums on two of its sides.",
        python_features.sums_on_two_sides,
    ),
    Family(
        "check-in-one-place-greek",
        "A check that is written four times becomes one function.",
        typescript_files.check_in_one_place,
    ),
    Family(
        "variables-without-a-default",
        "The variables without which a program stops are told from the others.",
        text_reading.without_a_default,
    ),
    Family(
        "first-separator-greek",
        "Only the first separator of a line separates, and the others belong to the value.",
        python_fixes.first_separator,
    ),
    Family(
        "times-before-plus",
        "A small calculation in which times comes before plus and minus.",
        rust_repairs.times_before_plus,
    ),
    Family(
        "needed-before-others-greek",
        "Jobs get an order in which nothing comes before what it needs.",
        python_records.needed_first,
    ),
    Family(
        "column-that-the-table-lacks",
        "One of three queries asks a table for a column that it does not have.",
        text_questions.no_such_column,
    ),
    Family(
        "day-as-text-greek",
        "A day becomes a text with two digits, and months count from zero.",
        typescript_texts.day_as_text,
    ),
    Family(
        "names-filled-into-a-letter",
        "Values are put into a text exactly once and exactly as they are.",
        python_features.names_filled_in,
    ),
    Family(
        "switch-that-is-off-already-greek",
        "Rights are bits, and taking one that is not there changes nothing.",
        rust_repairs.stays_off,
    ),
    Family(
        "last-rule-that-fits",
        "Of many rules and exceptions, the last one that fits decides.",
        python_features.last_rule_decides,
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
        "next-run-of-a-job-greek",
        "The next run of a job follows from a line of a time plan and the day of today.",
        text_questions.next_run,
    ),
    Family(
        "words-that-are-used-most",
        "Words are counted, and those that are as frequent have an order too.",
        rust_features.most_used_words,
    ),
    Family(
        "memory-that-mixes-up-mixed",
        "A cache answers one question with the result of another one.",
        python_state.forgetful_memory,
    ),
    Family(
        "data-from-outside",
        "Data of a stranger is checked field by field, and nothing is believed.",
        typescript_data.checked_input,
    ),
    Family(
        "default-hides-a-mistake-mixed",
        "A default stands in for a value that is wrong, and not only for a missing one.",
        python_state.only_the_missing,
    ),
    Family(
        "new-name-and-the-old-one",
        "A function gets a better name, and the old name goes on working.",
        typescript_files.new_name_old_name,
    ),
    Family(
        "version-that-suits-all-mixed",
        "The newest version is found that the wishes of three packages allow.",
        text_questions.version_for_all,
    ),
    Family(
        "time-before-the-start",
        "Days and minutes are counted also before the start, below zero.",
        rust_repairs.before_the_start,
    ),
    Family(
        "changed-for-a-while-mixed",
        "A setting is changed for a block and put back after it, also after an error.",
        python_state.put_back,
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
        "number-that-nobody-agreed-on",
        "A wish names a number that was agreed on, and the notes say that none was.",
        text_wishes.not_agreed_yet,
    ),
    Family(
        "newer-of-two-versions-mixed",
        "Versions are compared by their numbers, and a trial is older than the final one.",
        rust_features.newer_version,
    ),
    Family(
        "functions-made-in-a-loop",
        "Functions that are made in a loop all use the last value.",
        python_objects.made_in_a_loop,
    ),
    Family(
        "steps-around-each-other-mixed",
        "Each step lies around the next one and decides whether it runs.",
        typescript_waits.steps_around,
    ),
    Family(
        "names-that-a-pattern-lets-through",
        "A pattern is read sign by sign to see which names it accepts.",
        text_questions.fits_the_pattern,
    ),
    Family(
        "two-objects-one-meaning-greek",
        "Two objects with the same values are one place, also in a set.",
        python_objects.same_place_twice,
    ),
    Family(
        "error-and-not-the-end",
        "A bad line gives its caller an error and does not end the program.",
        rust_files.error_for_the_caller,
    ),
    Family(
        "child-forgets-its-parent-mixed",
        "A class that is built on another one leaves out what its parent does.",
        python_objects.child_and_parent,
    ),
    Family(
        "setting-through-three-files",
        "A choice of the caller has to go through three files to where it counts.",
        typescript_files.through_three_files,
    ),
    Family(
        "two-boats-with-one-name-greek",
        "Two things have one name, and a detail of the request says which is meant.",
        text_wishes.two_boats,
    ),
    Family(
        "word-that-is-no-pattern",
        "What somebody looks for is taken for a pattern, and its signs mean something.",
        python_objects.word_is_no_pattern,
    ),
    Family(
        "few-at-the-same-time-mixed",
        "Much work is done with only a few pieces running at a time.",
        typescript_waits.few_at_a_time,
    ),
    Family(
        "file-of-its-own",
        "Two functions move into a file of their own and do the same as before.",
        rust_files.file_of_its_own,
    ),
    Family(
        "two-sides-of-a-conflict-greek",
        "A stopped merge shows two sides, and only one key really differs.",
        text_questions.two_sides,
    ),
    Family(
        "two-keys-two-directions",
        "Rows are sorted by two keys in two directions, and gaps come last.",
        python_records.two_directions,
    ),
)
FAMILIES: Families = tuple(family.build for family in PRIVATE)
