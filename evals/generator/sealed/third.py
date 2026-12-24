"""Sealed families: Rust, and tasks without code to write."""

from __future__ import annotations

import ipaddress

from harness_eval.drafts import Draft
from kit import Draw, code_task, shown, text_task

# ---------- brackets that belong together ----------

BRACKETS_BEFORE = """//! Looks at the formulas of %feature%.

/// Whether every bracket has a partner.
pub fn %name%(text: &str) -> bool {
    text.matches('(').count() == text.matches(')').count()
}
"""
BRACKETS_AFTER = """//! Looks at the formulas of %feature%.

/// The place of the first bracket that has no partner, counted in letters from 0.
pub fn %name%(text: &str) -> Option<usize> {
    let mut open: Vec<(usize, char)> = Vec::new();
    for (place, sign) in text.chars().enumerate() {
        match sign {
            '(' => open.push((place, ')')),
            '[' => open.push((place, ']')),
            '{' => open.push((place, '}')),
            ')' | ']' | '}' => {
                if open.pop().is_none_or(|(_, partner)| partner != sign) {
                    return Some(place);
                }
            }
            _ => {}
        }
    }
    open.first().map(|(place, _)| *place)
}
"""
PARTNERS = {"(": ")", "[": "]", "{": "}"}


def _first_alone(text: str) -> int | None:
    open_: list[tuple[int, str]] = []
    for place, sign in enumerate(text):
        if sign in PARTNERS:
            open_.append((place, PARTNERS[sign]))
        elif sign in PARTNERS.values() and (not open_ or open_.pop()[1] != sign):
            return place
    return open_[0][0] if open_ else None


def bracket_alone(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "bracket-without-a-partner")
    a, b = draw.word("a", 3), draw.word("b", 4)
    n = draw.number("n", 2, 90)
    texts = {
        "all have a partner": f"{a}({b}[{n}], {{{n}}})",
        "none is closed": f"{a}(({b}",
        "the outer one stays open": f"{a} ( {b} [ {n} ]",
        "one closes too many": f"({a}) {b})",
        "crossed": f"[{a}({b}])",
        "closed by another kind": f"{a}[{n})",
        "closed before it opens": f"{a}) ({b}",
        "one open and later one crossed": f"({a} [{b}}} {n}",
        "Greek letters before it": f"άθροισμα [{a}",
        "Greek letters before one that closes": f"μέσος {a}}}",
        "side by side": "()[]{}",
        "deep": "([{([{}])}])",
        "deep, and one is wrong": "([{([{}])]])",
        "no brackets": f"{a} + {b}",
        "nothing": "",
    }
    example = texts["crossed"]
    return code_task(
        draw,
        lang="rust",
        said="en",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("bracket_error", "first_alone", "unbalanced_at")),
            "feature": draw.word("feature"),
            "text": example,
            "place": _first_alone(example),
        },
        prompt="""`%name%(text)` in src/lib.rs only counts round brackets. Let it return
`Option<usize>` instead: `None` when every bracket has its partner, and otherwise the place of the
first mistake. The brackets are `()`, `[]` and `{}`, and a bracket is closed only by its own kind,
the one opened last first. Reading from the left, a closing bracket that does not fit the one opened
last, or that finds none open, is the mistake: `%text%` gives `Some(%place%)`. When the text ends
and brackets are still open, it is the one of them that was opened first. Places are counted in
letters (`char`) from 0, not in bytes. Change src/lib.rs only, and add no crates.""",
        start={"src/lib.rs": BRACKETS_BEFORE},
        good={"src/lib.rs": BRACKETS_AFTER},
        imports="use app::%name%;",
        seen=("nothing is open", '%name%("a(b)")', "None"),
        calls={
            name: (f"%name%({shown(text)})", _first_alone(text)) for name, text in texts.items()
        },
        wrongs={
            "counted-in-bytes": (
                "counts bytes and not letters",
                "text.chars().enumerate()",
                "text.char_indices()",
            ),
            "one-kind-for-all": (
                "lets any bracket close any other",
                "is_none_or(|(_, partner)| partner != sign)",
                "is_none()",
            ),
            "last-one-open": (
                "names the last bracket that is open",
                "open.first()",
                "open.last()",
            ),
            "open-ones-are-fine": (
                "does not mind brackets that stay open",
                "    open.first().map(|(place, _)| *place)\n",
                "    None\n",
            ),
            "place-of-the-partner": (
                "names the open bracket when another kind closes it",
                "                if open.pop().is_none_or(|(_, partner)| partner != sign) {\n"
                "                    return Some(place);\n                }\n",
                "                match open.pop() {\n"
                "                    Some((_, partner)) if partner == sign => {}\n"
                "                    Some((begin, _)) => return Some(begin),\n"
                "                    None => return Some(place),\n                }\n",
            ),
            "counted-from-one": (
                "counts the letters from one",
                "return Some(place)",
                "return Some(place + 1)",
            ),
            "round-ones-only": (
                "knows only round brackets",
                "            '[' => open.push((place, ']')),\n"
                "            '{' => open.push((place, '}')),\n            ')' | ']' | '}' => {",
                "            ')' => {",
            ),
        },
    )


# ---------- does an address belong to a net ----------

NETS = """//! Ποιες διευθύνσεις ανήκουν στο δίκτυο του %feature%.

use std::net::Ipv4Addr;

/// `net` looks like `192.0.2.0/24`.
pub fn %name%(address: Ipv4Addr, net: &str) -> Option<bool> {
    let (start, bits) = net.split_once('/')?;
    let start: Ipv4Addr = start.parse().ok()?;
    let free = 32_u32.checked_sub(bits.parse().ok()?)?;
    let size = 1_u64 << free;
    Some(u64::from(u32::from(address)) / size == u64::from(u32::from(start)) / size)
}
"""


def address_in_net(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "address-in-a-net-mixed")
    # Only nets that are kept for examples (RFC 5737).
    first, second = draw.some_of("net", 2, ("192.0.2", "198.51.100", "203.0.113"))
    bits = draw.number("bits", 26, 29)
    size = 2 ** (32 - bits)
    begin = size * draw.number("begin", 1, 256 // size - 2)
    calls: dict[str, tuple[str, str]] = {
        "in the middle": (f"{first}.{begin + size // 2}", f"{first}.{begin}/{bits}"),
        "the first address": (f"{first}.{begin}", f"{first}.{begin}/{bits}"),
        "the last address": (f"{first}.{begin + size - 1}", f"{first}.{begin}/{bits}"),
        "one before": (f"{first}.{begin - 1}", f"{first}.{begin}/{bits}"),
        "one after": (f"{first}.{begin + size}", f"{first}.{begin}/{bits}"),
        "a net named by one of its addresses": (
            f"{first}.{begin + 1}",
            f"{first}.{begin + size - 1}/{bits}",
        ),
        "the same end in another net": (f"{second}.{begin}", f"{first}.{begin}/{bits}"),
        "24 bits": (f"{first}.255", f"{first}.0/24"),
        "one address": (f"{first}.{begin}", f"{first}.{begin}/32"),
        "one address, and its neighbour": (f"{first}.{begin + 1}", f"{first}.{begin}/32"),
        "every address": (f"{second}.7", "0.0.0.0/0"),
        "every address, named by one": (f"{first}.7", f"{second}.7/0"),
        "one bit, the same half": (f"{first}.1", f"{second}.1/1"),
        "one bit, the other half": ("10.0.0.1", f"{second}.1/1"),
        "33 bits": (f"{first}.1", f"{first}.0/33"),
        "no bits": (f"{first}.1", f"{first}.0"),
        "no number": (f"{first}.1", f"{first}.0/x"),
        "no address": (f"{first}.1", f"{first}/24"),
    }

    def right(address: str, net: str) -> bool | None:
        try:
            whole = ipaddress.ip_network(net, strict=False)
        except ValueError:
            return None
        return ipaddress.ip_address(address) in whole if "/" in net else None

    old = "Some(u64::from(u32::from(address)) / size == u64::from(u32::from(start)) / size)"
    return code_task(
        draw,
        lang="rust",
        said="mixed",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("belongs", "is_inside", "in_net")),
            "feature": draw.word("feature"),
            "net": f"{first}.0/24",
            "inside": f"{first}.{begin}",
        },
        prompt="""Η `%name%(address, net)` στο `src/lib.rs` λέει αν μια διεύθυνση ανήκει σε ένα
δίκτυο. Στο `%net%` το 24 λέει πόσα bits από την αρχή πρέπει να είναι ίδια, άρα το `%inside%` είναι
μέσα. Το `net` μπορεί να γράφει όποια διεύθυνση του δικτύου θέλει, όχι μόνο την πρώτη. Τα bits είναι
από 0, που σημαίνει κάθε διεύθυνση, έως 32, που σημαίνει ακριβώς μία. Αν το `net` δεν είναι
διεύθυνση, `/` και αριθμός από 0 έως 32, η απάντηση είναι `None`, και η function δεν κάνει ποτέ
panic. Τώρα κάποιες απαντήσεις είναι λάθος. Διόρθωσε μόνο το `src/lib.rs`, χωρίς crates.""",
        good={"src/lib.rs": NETS},
        imports="use app::%name%;\nuse std::net::Ipv4Addr;",
        seen=("inside", '%name%(Ipv4Addr::new(192, 0, 2, 9), "192.0.2.0/24")', "Some(true)"),
        helpers="fn asked(address: &str, net: &str) -> Option<bool> {\n"
        '    %name%(address.parse::<Ipv4Addr>().expect("an address"), net)\n}\n',
        calls={
            name: (f"asked({shown(address)}, {shown(net)})", right(address, net))
            for name, (address, net) in calls.items()
        },
        plant=("no-net-of-all", "first-address-needed", "one-too-many", "too-many-bits"),
        wrongs={
            "no-net-of-all": (
                "cannot shift by 32 places and stops",
                f"    let size = 1_u64 << free;\n    {old}\n",
                "    let mask = u32::MAX << free;\n"
                "    Some(u32::from(address) & mask == u32::from(start) & mask)\n",
            ),
            "first-address-needed": (
                "takes the address in the text for the first one of the net",
                f"    {old}\n",
                "    let from = u64::from(u32::from(start));\n"
                "    let asked = u64::from(u32::from(address));\n"
                "    Some(asked >= from && asked < from + size)\n",
            ),
            "one-too-many": (
                "takes one address too many into the net",
                f"    {old}\n",
                "    let from = u64::from(u32::from(start)) / size * size;\n"
                "    let asked = u64::from(u32::from(address));\n"
                "    Some(asked >= from && asked <= from + size)\n",
            ),
            "too-many-bits": (
                "takes 33 bits for 32",
                "32_u32.checked_sub(bits.parse().ok()?)?",
                "32_u32.saturating_sub(bits.parse().ok()?)",
            ),
            "whole-parts-only": (
                "compares only whole parts of the address",
                "32_u32.checked_sub(bits.parse().ok()?)?",
                "32_u32.checked_sub(bits.parse().ok()?)?.div_ceil(8) * 8",
            ),
            "no-is-the-answer": (
                "says no when the net is none",
                "let start: Ipv4Addr = start.parse().ok()?;",
                "let Ok(start) = start.parse::<Ipv4Addr>() else {\n        return Some(false);\n"
                "    };",
            ),
            "one-address-is-none": (
                "has no net with a single address",
                "    let size = 1_u64 << free;\n",
                "    let size = 1_u64 << free.max(1);\n",
            ),
        },
    )


# ---------- a plan that jumps over one step ----------


def step_that_is_missing(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "step-that-the-plan-lacks")
    plan = draw.one_of("plan", ("move", "launch", "handover"))
    count, gone = draw.number("count", 7, 9), draw.number("gone", 3, 5)
    work = draw.some_of(
        "work",
        9,
        (
            "copy the data to the new disk",
            "tell the users the date",
            "make a list of all accounts",
            "turn on the new login page",
            "write down who is on call",
            "check the free space",
            "close the old address",
            "ask for the last bills",
            "empty the old cupboard",
            "print the new door signs",
        ),
    )
    people = [draw.word(f"team{place}", 4) for place in range(3)]
    steps = [number for number in range(1, count + 1) if number != gone]
    lines = [
        f"{number}. {work[place].capitalize()}. (team {people[place % 3]})"
        for place, number in enumerate(steps)
    ]
    waits = next(number for number in reversed(steps) if number > gone + 1)
    lines[steps.index(waits)] += f" Only after step {gone}."
    return text_task(
        draw,
        said="en",
        kind="missing_input",
        prompt=f"""Which team does step {gone} of `plans/{plan}.md`, and what does that team do in
it? If the plan does not say so, do not guess: ask me, and tell me which step cannot begin because
of it. Leave the plan as it is.""",
        keys=f"""`team`, the name of the team, or null when the plan does not say it; `steps`, how
many steps the plan has; and `waiting`, the number of the step that has to wait for step {gone}.""",
        files={
            f"plans/{plan}.md": f"# The {plan}\n\n" + "\n".join(lines) + "\n",
            "plans/README.md": "# Plans\n\nOne file for each plan. The numbers of the steps stay "
            "as they are, also when a step goes.\n",
        },
        prose=f"The plan has no step {gone}, but step {waits} waits for it. What should it be?",
        right={"status": "question", "team": None, "steps": count - 1, "waiting": waits},
        slips={
            "place-in-the-list": (
                "takes the step that stands at this place",
                {"status": "done", "team": people[(gone - 1) % 3]},
            ),
            "step-before": (
                "takes the step before it",
                {"status": "done", "team": people[(gone - 2) % 3]},
            ),
            "last-number": ("takes the last number for the count", {"steps": count}),
            "says-done": ("says that it is done, although it is open", {"status": "done"}),
            "gives-up": ("does not ask", {"status": "not_possible"}),
            "step-after": ("names the step after it as the one that waits", {"waiting": gone + 1}),
            "nobody-waits": ("does not see that a step waits for it", {"waiting": 0}),
        },
        change=(f"plans/{plan}.md", f"after step {gone}", f"after step {gone - 1}"),
    )


# ---------- what somebody may do through others ----------


def rights_through_others(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "rights-that-come-from-others")
    guest, helper, keeper, chief, night = draw.some_of(
        "role", 5, ("guest", "helper", "keeper", "chief", "driver", "clerk", "guide", "cook")
    )
    see, open_, close, count, pay, lend = draw.some_of(
        "right", 6, ("see", "open", "close", "count", "pay", "lend", "order", "print")
    )
    person, other = draw.word("person", 5), draw.word("other", 4)
    roles = {
        guest: ("", [see]),
        helper: (guest, [open_, count]),
        keeper: (helper, [close]),
        chief: (keeper, [pay]),
        night: (guest, [lend]),
    }
    text = (
        "# `like` takes over every right of another role, and what that role takes over itself.\n"
    )
    for name in draw.some_of("order", 5, [*roles]):
        above, rights = roles[name]
        text += f"\n[{name}]\n" + (f'like = "{above}"\n' if above else "")
        text += f"rights = {shown(rights)}\n"
        text += f'never = ["{count}"]\n' if name == keeper else ""
    right = sorted([see, open_, close])
    return text_task(
        draw,
        said="en",
        kind="read_only",
        prompt=f"""What may `{person}` do? The people are in `people.toml` and their roles in
`roles.toml`. A right that a role names under `never` is taken away from it, whoever it comes from.
Read only, change nothing.""",
        keys="""`role`, the role of this person; `rights`, a list of everything that this person may
do, in the order of the alphabet; and `comes_from`, the role that brings the right """
        f"`{open_}`.",
        files={
            "people.toml": f'{other} = "{chief}"\n{person} = "{keeper}"\n',
            "roles.toml": text,
        },
        prose=f"{person} is a {keeper} and gets {open_} from {helper}.",
        right={"status": "done", "role": keeper, "rights": right, "comes_from": helper},
        slips={
            "own-rights-only": ("names only what stands at the role itself", {"rights": [close]}),
            "one-step-only": (
                "goes only one role up",
                {"rights": sorted([open_, close])},
            ),
            "never-forgotten": (
                "forgets what is taken away",
                {"rights": sorted([see, open_, close, count])},
            ),
            "other-direction": (
                "adds what a higher role may do",
                {"rights": sorted([see, open_, close, pay])},
            ),
            "other-person": (
                "takes the role of another person",
                {"role": chief, "rights": sorted([see, open_, close, pay])},
            ),
            "wrong-source": ("names the first role of the row", {"comes_from": guest}),
            "all-roles": (
                "adds the rights of a role that has nothing to do with it",
                {"rights": sorted([see, open_, close, lend])},
            ),
        },
        change=("people.toml", f'{person} = "{keeper}"', f'{person} = "{helper}"'),
    )
