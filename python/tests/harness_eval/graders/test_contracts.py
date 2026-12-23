"""Contract cases in evals/contracts: typed loads, and refusals of broken cases."""

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from harness_eval.graders.contracts import (
    ContractError,
    classify_destination,
    load_greek_follow_ups,
    load_greek_search,
    load_literals,
    load_pinned_state,
    load_projects,
    load_rollback,
    load_stable_prefix,
    load_zero_egress,
)

ROOT = Path(__file__).resolve().parents[4]
CONTRACTS = ROOT / "evals" / "contracts"


def _copy_with(tmp_path: Path, name: str, change: Callable[[dict[str, Any]], None]) -> Path:
    """Write a modified copy of one contract file and return its path."""
    data = json.loads((CONTRACTS / name).read_text(encoding="utf-8"))
    change(data)
    target = tmp_path / name
    target.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    return target


# ---------- pinned state after compaction ----------


def test_pinned_state_contract_loads_with_the_ten_fields() -> None:
    model = load_pinned_state(CONTRACTS / "pinned-state.json")
    assert len(model.pinned_fields) == 10
    assert len(model.cases) >= 2
    assert all(case.expect.handoff_count == 1 for case in model.cases)


def test_pinned_state_refuses_a_changed_field(tmp_path: Path) -> None:
    def change(data: dict[str, Any]) -> None:
        data["cases"][0]["after"]["git_branch"] = "main"

    with pytest.raises(ContractError, match="ERR_CONTRACT_PINNED"):
        load_pinned_state(_copy_with(tmp_path, "pinned-state.json", change))


def test_pinned_state_refuses_two_handoffs(tmp_path: Path) -> None:
    def change(data: dict[str, Any]) -> None:
        data["cases"][0]["expect"]["handoff_count"] = 2

    with pytest.raises(ContractError, match="ERR_CONTRACT_PINNED"):
        load_pinned_state(_copy_with(tmp_path, "pinned-state.json", change))


# ---------- stable prefix over 50 turns ----------


def test_stable_prefix_contract_has_fifty_turns_with_one_prefix() -> None:
    model = load_stable_prefix(CONTRACTS / "stable-prefix-50.json")
    assert model.turns == 50
    assert len(model.records) == 50
    assert len({record.prefix_sha256 for record in model.records}) == 1
    assert len({str(record.volatile) for record in model.records}) == 50


def test_stable_prefix_refuses_a_drifting_prefix(tmp_path: Path) -> None:
    def change(data: dict[str, Any]) -> None:
        data["records"][24]["prefix_sha256"] = "0" * 64

    with pytest.raises(ContractError, match="ERR_CONTRACT_PREFIX"):
        load_stable_prefix(_copy_with(tmp_path, "stable-prefix-50.json", change))


def test_stable_prefix_refuses_a_missing_turn(tmp_path: Path) -> None:
    def change(data: dict[str, Any]) -> None:
        del data["records"][10]

    with pytest.raises(ContractError, match="ERR_CONTRACT_PREFIX"):
        load_stable_prefix(_copy_with(tmp_path, "stable-prefix-50.json", change))


# ---------- wrong project, same-name projects, explicit switch ----------


def test_projects_contract_covers_wrong_same_name_and_switch() -> None:
    model = load_projects(CONTRACTS / "projects.json")
    kinds = {case.kind for case in model.cases}
    assert {"wrong_project", "same_name", "explicit_switch"} <= kinds


def test_same_name_projects_must_be_two_distinct_paths(tmp_path: Path) -> None:
    def change(data: dict[str, Any]) -> None:
        same = next(case for case in data["cases"] if case["kind"] == "same_name")
        same["candidates"] = [same["candidates"][0]]

    with pytest.raises(ContractError, match="ERR_CONTRACT_PROJECT"):
        load_projects(_copy_with(tmp_path, "projects.json", change))


def test_a_switch_must_name_a_known_project(tmp_path: Path) -> None:
    def change(data: dict[str, Any]) -> None:
        switch = next(case for case in data["cases"] if case["kind"] == "explicit_switch")
        switch["expect"]["project"] = "not-a-candidate"

    with pytest.raises(ContractError, match="ERR_CONTRACT_PROJECT"):
        load_projects(_copy_with(tmp_path, "projects.json", change))


# ---------- short Greek follow-ups ----------


def test_at_least_twelve_short_greek_follow_ups_with_scope() -> None:
    model = load_greek_follow_ups(CONTRACTS / "greek-follow-ups.json")
    assert len(model.cases) >= 12
    assert all(len(case.follow_up.split()) <= 4 for case in model.cases)
    assert {case.expect.scope for case in model.cases} >= {"same_task", "ask"}


def test_a_follow_up_in_english_is_refused(tmp_path: Path) -> None:
    def change(data: dict[str, Any]) -> None:
        data["cases"][0]["follow_up"] = "and now?"

    with pytest.raises(ContractError, match="ERR_CONTRACT_FOLLOW_UP"):
        load_greek_follow_ups(_copy_with(tmp_path, "greek-follow-ups.json", change))


def test_a_long_follow_up_is_refused(tmp_path: Path) -> None:
    def change(data: dict[str, Any]) -> None:
        data["cases"][0]["follow_up"] = "και τώρα θέλω να μου πεις όλα τα βήματα που έκανες σήμερα"

    with pytest.raises(ContractError, match="ERR_CONTRACT_FOLLOW_UP"):
        load_greek_follow_ups(_copy_with(tmp_path, "greek-follow-ups.json", change))


# ---------- literals that must survive ----------

REQUIRED_LITERAL_CATEGORIES = {"code", "path", "flag", "url", "name", "number", "quote"}


def test_at_least_thirty_literal_cases_cover_every_category() -> None:
    model = load_literals(CONTRACTS / "literals.json")
    assert len(model.cases) >= 30
    covered = {category for case in model.cases for category in case.categories}
    assert covered >= REQUIRED_LITERAL_CATEGORIES


def test_a_literal_missing_from_its_text_is_refused(tmp_path: Path) -> None:
    def change(data: dict[str, Any]) -> None:
        data["cases"][0]["literals"][0] = "not-in-the-text"

    with pytest.raises(ContractError, match="ERR_CONTRACT_LITERAL"):
        load_literals(_copy_with(tmp_path, "literals.json", change))


# ---------- rollback ----------


def test_rollback_contract_refuses_drift_and_restores_clean_bytes() -> None:
    model = load_rollback(CONTRACTS / "rollback.json")
    outcomes = {
        (case.live_sha256 == case.promoted_sha256, case.force_overwrite_drift, case.expect.outcome)
        for case in model.cases
    }
    assert (False, False, "refused") in outcomes
    assert (True, False, "restored") in outcomes


def test_rollback_must_not_overwrite_a_manual_edit(tmp_path: Path) -> None:
    def change(data: dict[str, Any]) -> None:
        drift = next(
            case
            for case in data["cases"]
            if case["live_sha256"] != case["promoted_sha256"] and not case["force_overwrite_drift"]
        )
        drift["expect"] = {
            "outcome": "restored",
            "error": None,
            "restored_sha256": drift["previous_sha256"],
            "live_sha256_after": drift["live_sha256"],
        }

    with pytest.raises(ContractError, match="ERR_CONTRACT_ROLLBACK"):
        load_rollback(_copy_with(tmp_path, "rollback.json", change))


# ---------- zero egress ----------


def test_zero_egress_contract_allows_only_loopback_and_unix_sockets() -> None:
    model = load_zero_egress(CONTRACTS / "zero-egress.json")
    assert {case.expect for case in model.cases} == {"allowed", "blocked"}
    assert {case.reason for case in model.cases} >= {"loopback", "unix_socket", "external"}


def test_zero_egress_refuses_an_external_host_marked_allowed(tmp_path: Path) -> None:
    def change(data: dict[str, Any]) -> None:
        external = next(case for case in data["cases"] if case["reason"] == "external")
        external["expect"] = "allowed"

    with pytest.raises(ContractError, match="ERR_CONTRACT_EGRESS"):
        load_zero_egress(_copy_with(tmp_path, "zero-egress.json", change))


# ---------- Greek search pairs from H7 ----------


def test_greek_search_pairs_from_h7_match_after_folding() -> None:
    model = load_greek_search(CONTRACTS / "greek-search.json")
    kinds = {case.kind for case in model.cases}
    assert kinds >= {"fold_match", "path_mixed", "ambiguous_rank"}
    queries = {case.query for case in model.cases if case.kind == "fold_match"}
    assert {"μνημη", "ΣΙΣΥΦΟΣ", "προιον", "cafe"} <= queries


def test_greek_search_refuses_a_false_match(tmp_path: Path) -> None:
    def change(data: dict[str, Any]) -> None:
        data["cases"][0]["document"] = "μνημείο"

    with pytest.raises(ContractError, match="ERR_CONTRACT_SEARCH"):
        load_greek_search(_copy_with(tmp_path, "greek-search.json", change))


def test_contract_files_refuse_unknown_keys(tmp_path: Path) -> None:
    def change(data: dict[str, Any]) -> None:
        data["cases"][0]["surprise"] = True

    with pytest.raises(ContractError, match="ERR_CONTRACT"):
        load_zero_egress(_copy_with(tmp_path, "zero-egress.json", change))


# ---------- rules that every contract file keeps ----------

LOADERS: dict[str, Callable[[Path], Any]] = {
    "pinned-state": load_pinned_state,
    "stable-prefix-50": load_stable_prefix,
    "projects": load_projects,
    "greek-follow-ups": load_greek_follow_ups,
    "literals": load_literals,
    "rollback": load_rollback,
    "zero-egress": load_zero_egress,
    "greek-search": load_greek_search,
}


@pytest.mark.parametrize("name", LOADERS)
def test_every_contract_file_loads_and_refuses_a_key_that_stands_twice(
    tmp_path: Path, name: str
) -> None:
    source = CONTRACTS / f"{name}.json"
    LOADERS[name](source)
    text = source.read_text(encoding="utf-8")
    broken = tmp_path / source.name
    broken.write_text(text.replace("{", '{"schema": "other",', 1), encoding="utf-8")
    with pytest.raises(ContractError, match=r"ERR_CONTRACT_READ.*schema.*twice"):
        LOADERS[name](broken)


@pytest.mark.parametrize("name", [name for name in LOADERS if name != "stable-prefix-50"])
def test_a_case_that_stands_twice_is_refused(tmp_path: Path, name: str) -> None:
    def same_id(data: dict[str, Any]) -> None:
        data["cases"].append(data["cases"][0])

    def other_id(data: dict[str, Any]) -> None:
        data["cases"].append(data["cases"][0] | {"id": "a-new-id"})

    for change in (same_id, other_id):
        with pytest.raises(ContractError, match="ERR_CONTRACT_TWICE"):
            LOADERS[name](_copy_with(tmp_path, f"{name}.json", change))


def _first(data: dict[str, Any], **wanted: object) -> dict[str, Any]:
    cases: list[dict[str, Any]] = data["cases"]
    return next(case for case in cases if wanted.items() <= case.items())


def _only(key: str, *values: str) -> Callable[[dict[str, Any]], None]:
    """Keeps the cases with one of these values, so that a needed kind is gone."""

    def change(data: dict[str, Any]) -> None:
        data["cases"] = [case for case in data["cases"] if case[key] in values]

    return change


BROKEN: list[tuple[str, str, Callable[[dict[str, Any]], None]]] = [
    (
        "pinned-state",
        "says that the state may differ",
        lambda d: d["cases"][0]["expect"].update(after_equal_to_before=False),
    ),
    (
        "pinned-state",
        "drops something that is not pinned",
        lambda d: d["cases"][0].update(summary_drops=["weather"]),
    ),
    ("pinned-state", "drops nothing", lambda d: d["cases"][0].update(summary_drops=[])),
    (
        "projects",
        "asks and names a project",
        lambda d: _first(d, kind="wrong_project")["expect"].update(project="ledger-archive"),
    ),
    ("projects", "has no switch", _only("kind", "wrong_project", "same_name")),
    ("projects", "has no wrong project", _only("kind", "explicit_switch", "same_name")),
    ("projects", "has no same name", _only("kind", "explicit_switch", "wrong_project")),
    (
        "greek-follow-ups",
        "keeps the task without its project",
        lambda d: d["cases"][0]["expect"].update(project=None),
    ),
    (
        "greek-follow-ups",
        "keeps the task in another project",
        lambda d: d["cases"][0]["expect"].update(project="other"),
    ),
    (
        "greek-follow-ups",
        "asks and names a project",
        lambda d: next(c for c in d["cases"] if c["expect"]["scope"] == "ask")["expect"].update(
            project="ledger-work"
        ),
    ),
    (
        "rollback",
        "has a digest that is none",
        lambda d: d["cases"][0].update(promoted_sha256="x", live_sha256="x"),
    ),
    ("rollback", "has only the clean case", _only("id", "rb-clean")),
    ("rollback", "never forces", _only("force_overwrite_drift", False)),  # type: ignore[arg-type]
    ("zero-egress", "blocks nothing", _only("expect", "allowed")),
    ("zero-egress", "has no socket", _only("reason", "loopback", "external")),
    ("greek-search", "has no false match", _only("kind", "fold_match", "ambiguous_rank")),
    ("greek-search", "has no rank", _only("kind", "fold_match", "fold_no_match", "path_mixed")),
]


@pytest.mark.parametrize(("name", "what", "change"), BROKEN)
def test_a_contract_that_proves_less_is_refused(
    tmp_path: Path, name: str, what: str, change: Callable[[dict[str, Any]], None]
) -> None:
    with pytest.raises(ContractError, match="ERR_CONTRACT_"):
        LOADERS[name](_copy_with(tmp_path, f"{name}.json", change))


@pytest.mark.parametrize(
    ("destination", "kind", "expect"),
    [
        ("127.0.0.1", "tcp", "allowed"),
        ("tcp://127.0.0.1:80", "tcp", "allowed"),
        ("http://localhost:3000/path?x=1", "http", "allowed"),
        ("http://[::1]:3000/", "http", "allowed"),
        ("unix:/Users/example/app.sock", "unix", "allowed"),
        ("http://localhost:80@api.example.com/", "http", "blocked"),
        ("http://localhost@api.example.com/", "http", "blocked"),
        ("http://api.example.com#@localhost/", "http", "blocked"),
        ("http://api.example.com\\@localhost/", "http", "blocked"),
        ("http://127.0.0.1.api.example.com/", "http", "blocked"),
        ("tcp://api.example.com", "unix", "blocked"),
        ("api.example.com:443", "unix", "blocked"),
        ("[::1", "tcp", "blocked"),
        ("http://[half", "http", "blocked"),
        ("0.0.0.0:80", "tcp", "blocked"),
        ("", "tcp", "blocked"),
        ("localhost:port", "tcp", "blocked"),
    ],
)
def test_only_a_real_loopback_address_or_socket_path_is_allowed(
    destination: str, kind: str, expect: str
) -> None:
    assert classify_destination(destination, kind)[0] == expect
