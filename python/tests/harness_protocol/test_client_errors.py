"""The one error class of the Python kernel client: stable codes, outcome, retry class, and no
secrets (plan H1)."""

from __future__ import annotations

from harness_protocol.client import KernelError


def test_text_names_the_code_and_the_outcome() -> None:
    error = KernelError("ERR_DEADLINE", "no answer in time", outcome="unknown_outcome")
    assert str(error) == "KernelError ERR_DEADLINE (unknown_outcome): no answer in time"


def test_retry_defaults_to_never_and_rpc_code_to_none() -> None:
    error = KernelError("ERR_CLOSED", "closed", outcome="not_sent")
    assert error.retry == "never"
    assert error.rpc_code is None
    assert error.details == {}


def test_json_form_has_the_documented_keys() -> None:
    error = KernelError(
        "ERR_UNAUTHENTICATED",
        "refused",
        outcome="answered",
        retry="never",
        details={"file": "owner.token"},
        rpc_code=-32001,
    )
    assert error.to_json() == {
        "code": "ERR_UNAUTHENTICATED",
        "retry": "never",
        "outcome": "answered",
        "message": "refused",
        "details": {"file": "owner.token"},
        "rpc_code": -32001,
    }


def test_details_cannot_be_changed_after_the_error_is_made() -> None:
    details = {"length": 3}
    error = KernelError("ERR_SOCKET_PATH", "too long", outcome="not_sent", details=details)
    details["length"] = 99
    assert error.details == {"length": 3}
