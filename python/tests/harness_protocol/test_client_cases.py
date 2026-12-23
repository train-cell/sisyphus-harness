"""Runs the cases of cases.json against the Python client.  The TypeScript suite reads the same file
(packages/protocol/test/client/support/shared-cases.ts), so both clients must answer every case
alike (plan H1). A case that fails says which step and which value differed."""

from __future__ import annotations

import json
import re
import subprocess
import traceback
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from pathlib import Path
from typing import Any, Final, cast

import pytest
from harness_protocol.client import KernelClient, KernelError, Principal, Token
from tests.harness_protocol.client_support import (
    CASE_FILE,
    FakeKernel,
    kill_kernel,
    make_home,
    prepare_tokens,
    remove_homes,
    start_kernel,
    system_call,
)

Json = Any
CASE_DOCUMENT: Final[dict[str, Any]] = json.loads(CASE_FILE.read_text(encoding="utf-8"))
CASES: Final[list[dict[str, Any]]] = list(CASE_DOCUMENT["cases"])


@pytest.fixture(autouse=True)
def _remove_homes() -> object:
    yield
    remove_homes()


def expand(value: Json) -> Json:
    """Expands the macros of the case file: "@repeat:x:n" and "@contract:name" (see cases.json)."""
    if isinstance(value, str):
        repeat = re.fullmatch(r"@repeat:(.):(\d+)", value)
        if repeat is not None:
            return repeat.group(1) * int(repeat.group(2))
        contract = re.fullmatch(r"@contract:(.+)", value)
        if contract is not None:
            name = contract.group(1)
            override = CASE_DOCUMENT["contracts"].get(name)
            if override is None:
                raise AssertionError(f"no contract named {name} in cases.json")
            return {**CASE_DOCUMENT["contract_template"], **override}
        return value
    if isinstance(value, list):
        return [expand(item) for item in value]
    if isinstance(value, dict):
        return {key: expand(item) for key, item in value.items()}
    return value


def contains(actual: Json, expected: Json) -> bool:
    """True when every key of `expected` has the same value in `actual`. Values compare as JSON
    text."""
    if isinstance(expected, dict):
        if not isinstance(actual, dict):
            return False
        return all(contains(actual.get(key), value) for key, value in expected.items())
    return json.dumps(actual, sort_keys=True, ensure_ascii=False) == json.dumps(
        expected, sort_keys=True, ensure_ascii=False
    )


class Run:
    """The state of one case: the home, the kernel or fake that serves it and the clients that are
    open."""

    def __init__(self) -> None:
        self.home: Path | None = None
        self.kernel: subprocess.Popen[bytes] | None = None
        self.fake: FakeKernel | None = None
        self.clients: list[KernelClient] = []
        self.last_client: KernelClient | None = None

    def close(self) -> None:
        for client in self.clients:
            client.close()
        if self.fake is not None:
            self.fake.close()
        if self.kernel is not None:
            kill_kernel(self.kernel)


def _need_home(run: Run) -> Path:
    if run.home is None:
        raise AssertionError("the case has no home yet")
    return run.home


def run_case(case: dict[str, Any]) -> None:
    run = Run()
    try:
        if case["server"] == "fake":
            run.home = make_home()
            prepare_tokens(run.home)
            run.fake = FakeKernel(run.home, case.get("script", "plain"))
        for index, step in enumerate(case["steps"]):
            try:
                run_step(run, step)
            except AssertionError as failure:
                raise AssertionError(f"{case['id']}, step {index + 1}: {failure}") from failure
    finally:
        run.close()


def run_step(run: Run, step: dict[str, Any]) -> None:
    if "home" in step:
        run.home = make_home(long=step["home"] == "long")
        prepare_tokens(run.home)
    elif "start_kernel" in step:
        if run.home is None:
            run.home = make_home()
        (run.home / "run").mkdir(mode=0o700, parents=True, exist_ok=True)
        run.kernel = start_kernel(run.home, step["start_kernel"].get("fault"))
    elif "kill_kernel" in step:
        if run.kernel is not None:
            kill_kernel(run.kernel)
        run.kernel = None
    elif "setup_session" in step:
        spec = step["setup_session"]
        system_call(
            _need_home(run),
            "ledger.session_create",
            {
                "session_id": spec["session_id"],
                "surface": "tui",
                "mode": "ask",
                "model_profile": "default",
                "project_id": spec["project_id"],
            },
        )
    elif "chmod" in step:
        spec = step["chmod"]
        (_need_home(run) / "run" / spec["file"]).chmod(int(spec["mode"], 8))
    elif "connect" in step:
        connect_step(run, step["connect"])
    elif "calls" in step:
        calls_step(run, step)
    elif "expect_fake_seen_at_least" in step:
        if run.fake is None:
            raise AssertionError("expect_fake_seen_at_least needs a fake server")
        for method, count in step["expect_fake_seen_at_least"].items():
            seen = run.fake.seen.get(method, 0)
            if seen < count:
                raise AssertionError(
                    f"the fake saw {seen} {method} calls, expected at least {count}"
                )
    elif "expect_fake_seen" in step:
        if run.fake is None:
            raise AssertionError("expect_fake_seen needs a fake server")
        for method, count in step["expect_fake_seen"].items():
            seen = run.fake.seen.get(method, 0)
            if seen != count:
                raise AssertionError(f"the fake saw {seen} {method} calls, expected {count}")
    else:
        raise AssertionError(f"unknown step {sorted(step)}")


def connect_step(run: Run, spec: dict[str, Any]) -> None:
    principal = cast(Principal, str(spec["as"]))
    expect = spec.get("expect")
    try:
        if "token" in spec:
            token = Token("0" * 64 if spec["token"] == "wrong" else str(spec["token"]))
            socket_path = _need_home(run) / "run" / "kernel.sock"
            client = KernelClient.connect_with(socket_path, token)
        else:
            client = KernelClient.connect(_need_home(run), principal)
    except KernelError as error:
        if expect is None or "error" not in expect:
            raise
        check_error(run, error, expect["error"])
        return
    if expect is not None and "error" in expect:
        client.close()
        raise AssertionError("the connection was accepted, but an error was expected")
    run.clients.append(client)
    run.last_client = client


def calls_step(run: Run, step: dict[str, Any]) -> None:
    client = run.last_client
    if client is None:
        raise AssertionError("a call needs a connection first")
    copies: list[dict[str, Any]] = []
    for spec in step["calls"]:
        copies.extend([spec] * int(spec.get("repeat", 1)))

    def send(spec: dict[str, Any]) -> object:
        options: dict[str, Any] = {}
        if "deadline_ms" in spec:
            options["deadline_ms"] = int(spec["deadline_ms"])
        if "resolve_large" in spec:
            options["resolve_large_answer_project"] = str(spec["resolve_large"])
        params = expand(spec.get("params", {}))
        return client.call(str(spec["method"]), params, **options)

    if step.get("parallel") is True:
        with ThreadPoolExecutor(max_workers=len(copies)) as pool:
            futures = [pool.submit(send, spec) for spec in copies]
            for spec, future in zip(copies, futures, strict=True):
                check_outcome(run, _settle(future.result), spec["expect"])
        return
    for spec in copies:
        check_outcome(run, _settle(partial(send, spec)), spec["expect"])


def _settle(call: Callable[[], object]) -> tuple[bool, Any]:
    """Runs a call and keeps its answer or its error, so the case file can compare both."""
    try:
        return True, call()
    except KernelError as error:
        return False, error


def check_outcome(run: Run, outcome: tuple[bool, Any], expect: dict[str, Any]) -> None:
    ok, value = outcome
    if "error" in expect:
        if ok:
            raise AssertionError(f"expected {expect['error']['code']}, got a value")
        check_error(run, value, expect["error"])
        return
    if not ok:
        raise AssertionError(f"expected an answer, got {value!r}")
    if "result" in expect and not contains(value, expect["result"]):
        raise AssertionError(
            f"the answer {json.dumps(value)} does not contain {json.dumps(expect['result'])}"
        )


def check_error(run: Run, error: object, expect: dict[str, Any]) -> None:
    failure = error if isinstance(error, KernelError) else None
    if failure is None:
        raise AssertionError(f"expected a KernelError with {expect['code']}, got {error!r}")
    allowed = [expect["code"]] if isinstance(expect["code"], str) else list(expect["code"])
    if failure.code not in allowed:
        raise AssertionError(f"code {failure.code}, expected {' or '.join(allowed)}")
    if failure.outcome != expect["outcome"]:
        raise AssertionError(f"outcome {failure.outcome}, expected {expect['outcome']}")
    if "retry" in expect and failure.retry != expect["retry"]:
        raise AssertionError(f"retry {failure.retry}, expected {expect['retry']}")
    if "rpc_code" in expect and failure.rpc_code != expect["rpc_code"]:
        raise AssertionError(f"rpc code {failure.rpc_code}, expected {expect['rpc_code']}")
    check_no_token(run, failure)


def check_no_token(run: Run, error: KernelError) -> None:
    """A token must not show in any text of an error: its message, its JSON, its repr or its
    traceback."""
    secrets_found: list[str] = []
    if run.home is not None:
        for name in ("owner.token", "system.token"):
            path = run.home / "run" / name
            if path.exists():
                secrets_found.append(path.read_text(encoding="utf-8").strip())
    texts = [
        str(error),
        repr(error),
        json.dumps(error.to_json()),
        "".join(traceback.format_exception(error)),
    ]
    for secret in secrets_found:
        if secret and any(secret in text for text in texts):
            raise AssertionError("a token appears in the text of an error")


@pytest.mark.parametrize("case", CASES, ids=[str(case["id"]) for case in CASES])
def test_shared_case(case: dict[str, Any]) -> None:
    run_case(case)
