"""Read docs/PLAN.md and turn it into checkable anchors.

An anchor names one sentence or clause that the plan trace must cover:
  I:M1.4#2     second sentence of the finish line on the build card of chunk M1.4
  G:M1#3       third clause of the build gate of milestone M1 (§18)
  S:A1         mandatory scenario A1 (§11.5)
  H14:P0#E1    first exit sentence of the acceptance checks for Codex phase P0 (Appendix H14)
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path

CARD = re.compile(
    r"^\| \*\*(?P<id>M\d\.\d)\*\*(?P<marks>[^|]*)\| (?P<after>[^|]*) \| (?P<owns>[^|]*) \| "
    r"(?P<finish>.*) \| (?P<read>[^|]*) \|$"
)
GATE = re.compile(r"^\*\*Build gate:\*\* (?P<text>.+)$")
MILESTONE = re.compile(r"^### (?P<id>M\d) · ")
SCENARIO = re.compile(
    r"^\| \*\*(?P<id>[ABG]\d) · [^|]*\*\*[^|]*\| (?P<milestone>M\d) \| (?P<text>.*) \|$"
)
H14_HEAD = re.compile(r"^#### (?P<title>.*) \(Codex (?P<phase>P\d)\)$")
H14_PART = re.compile(r"^\*\*(?P<kind>Deliver|Exit)\*\*(?: —)? (?P<text>.+)$")
# Appendix J came later, so no card names it. Its last line says which chunks build which part.
BUILT_BY = re.compile(r"^Built by: (?P<text>.+)$")
SENTENCE = re.compile(r"(?<=[.;])\s+(?=[A-Z0-9`“\"])")
TRACED_SECTIONS = range(3, 18)
TRACED_APPENDICES = ("A", "B", "C", "D", "H", "J")
# Sections whose unnumbered headings are traced one by one.
SPLIT_BY_HEADING = {"13", "14", "15", "A", "B", "C"}


@dataclass(frozen=True)
class Card:
    chunk: str
    high_risk: bool
    optional: bool
    after: tuple[str, ...]
    owns: str
    finish: tuple[str, ...]
    read: str


@dataclass
class Plan:
    cards: dict[str, Card] = field(default_factory=dict)
    anchors: dict[str, str] = field(default_factory=dict)
    # Sections that some row must refer to, and all headings that a row may refer to.
    sections: dict[str, str] = field(default_factory=dict)
    headings: set[str] = field(default_factory=set)
    # Codex phase of Appendix H14 -> the milestones whose gates it belongs to.
    phases: dict[str, tuple[str, ...]] = field(default_factory=dict)
    scenario_milestone: dict[str, str] = field(default_factory=dict)
    titles: dict[str, str] = field(default_factory=dict)
    # Chunk -> the parts of Appendix J that it builds.
    built_by: dict[str, tuple[str, ...]] = field(default_factory=dict)

    def anchors_with(self, prefix: str) -> dict[str, str]:
        return {key: text for key, text in self.anchors.items() if key.startswith(prefix)}

    def anchors_of_chunk(self, chunk: str) -> dict[str, str]:
        return self.anchors_with(f"I:{chunk}#")

    def anchors_of_gate(self, milestone: str, passed: set[str]) -> dict[str, str]:
        """Everything the build gate of a milestone has to prove (§18.0): its clauses, its
        scenarios, and each phase of H14 whose other milestones have passed already."""
        found = self.anchors_with(f"G:{milestone}#")
        for name, owner in self.scenario_milestone.items():
            if owner == milestone:
                found |= self.anchors_with(f"S:{name}")
        for phase, owners in self.phases.items():
            if milestone in owners and passed | {milestone} >= set(owners):
                found |= self.anchors_with(f"H14:{phase}#")
        return found


def split_sentences(text: str) -> list[str]:
    return [part.strip() for part in SENTENCE.split(text.strip()) if part.strip()]


def slug(title: str) -> str:
    plain = re.sub(r"\(.*?\)", "", title.replace("`", "")).lower()
    return re.sub(r"[^a-z0-9]+", "-", plain).strip("-")


def load_plan(path: Path) -> Plan:
    plan = Plan()
    section = ""
    milestone = ""
    phase = ""
    in_code = False
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("```"):
            in_code = not in_code
        if in_code:
            continue
        if line.startswith("#"):
            section = read_heading(plan, line, section)
            found = MILESTONE.match(line)
            milestone = (
                found.group("id") if found else ("" if line.startswith("## ") else milestone)
            )
            head = H14_HEAD.match(line)
            phase = head.group("phase") if head else ("" if line.startswith("### ") else phase)
            if head:
                plan.phases[phase] = tuple(sorted(set(re.findall(r"M\d", head.group("title")))))
            continue
        read_line(plan, line, milestone, phase)
    return plan


def read_heading(plan: Plan, line: str, section: str) -> str:
    level = len(line) - len(line.lstrip("#"))
    title = line[level:].strip()
    if level == 2:
        numbered = re.match(r"(\d+)\. (.+)", title)
        lettered = re.match(r"Appendix ([A-Z]) · (.+)", title)
        section = numbered.group(1) if numbered else lettered.group(1) if lettered else ""
        plan.headings.add(section)
        if is_traced(section):
            plan.sections[section] = title
    elif level == 3:
        numbered = re.match(r"(\d+\.\d+|[HJ]\d+)\b[ ·]*(.*)", title)
        if numbered:
            plan.headings.add(numbered.group(1))
        if not is_traced(section):
            return section
        if numbered:
            plan.sections[numbered.group(1)] = title
            plan.sections.pop(section, None)
        elif section in SPLIT_BY_HEADING:
            plan.sections[f"{section}:{slug(title)}"] = title
    return section


def is_traced(section: str) -> bool:
    if section.isdigit():
        return int(section) in TRACED_SECTIONS
    return section in TRACED_APPENDICES


def read_line(plan: Plan, line: str, milestone: str, phase: str) -> None:
    chunk = re.match(r"^- \[ \] \*\*(M\d\.\d) (.*?)\*\*", line)
    if chunk:
        plan.titles[chunk.group(1)] = chunk.group(2).rstrip(":,.")
    card = CARD.match(line)
    if card:
        name = card.group("id")
        finish = tuple(split_sentences(card.group("finish")))
        plan.cards[name] = Card(
            name,
            "high risk" in card.group("marks"),
            "optional" in card.group("marks"),
            tuple(re.findall(r"M\d\.\d", card.group("after"))),
            card.group("owns"),
            finish,
            card.group("read"),
        )
        for number, text in enumerate(finish, start=1):
            plan.anchors[f"I:{name}#{number}"] = text
    gate = GATE.match(line)
    if gate and milestone:
        for number, text in enumerate(gate.group("text").rstrip(".").split("; "), start=1):
            plan.anchors[f"G:{milestone}#{number}"] = text
    scenario = SCENARIO.match(line)
    if scenario:
        plan.anchors[f"S:{scenario.group('id')}"] = scenario.group("text")
        plan.scenario_milestone[scenario.group("id")] = scenario.group("milestone")
    built = BUILT_BY.match(line)
    for text in built.group("text").split(", ") if built else ():
        section = text.partition(" in ")[0]
        for name in re.findall(r"M\d\.\d", text) if re.fullmatch(r"J\d+", section) else ():
            plan.built_by[name] = (*plan.built_by.get(name, ()), section)
    part = H14_PART.match(line)
    if part and phase:
        letter = part.group("kind")[0]
        for number, text in enumerate(split_sentences(part.group("text")), start=1):
            plan.anchors[f"H14:{phase}#{letter}{number}"] = text
