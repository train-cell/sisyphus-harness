"""The one error class of the client, and the decoding of the kernel's failure objects."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Final

from harness_protocol.client.common import Outcome, Retry
from harness_protocol.reader import JsonValue


class KernelError(Exception):
    """The one error class of the client. `code` is stable; `outcome` says whether the kernel may
    have run the call."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        outcome: Outcome,
        retry: Retry = "never",
        details: Mapping[str, JsonValue] | None = None,
        rpc_code: int | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.outcome = outcome
        self.retry = retry
        self.details: dict[str, JsonValue] = dict(details or {})
        self.rpc_code = rpc_code

    def __str__(self) -> str:
        return f"KernelError {self.code} ({self.outcome}): {self.message}"

    def to_json(self) -> dict[str, JsonValue]:
        """The error as JSON. It holds no token, by construction."""
        return {
            "code": self.code,
            "retry": self.retry,
            "outcome": self.outcome,
            "message": self.message,
            "details": self.details,
            "rpc_code": self.rpc_code,
        }


class CommandConflictError(KernelError):
    """ERR_COMMAND_CONFLICT: the command ID was used with another method or other content. Nothing
    changed. Never repeated."""


class StaleBaseError(KernelError):
    """ERR_STALE_BASE: the expected revision is not the stored one. Nothing changed. Never
    repeated."""


class NeedsReviewError(KernelError):
    """ERR_NEEDS_REVIEW: a store command stopped where no known state explains it. A person must
    look at it before this command can be repeated. Never repeated."""


_TYPED: Final[dict[str, type[KernelError]]] = {
    "ERR_COMMAND_CONFLICT": CommandConflictError,
    "ERR_STALE_BASE": StaleBaseError,
    "ERR_NEEDS_REVIEW": NeedsReviewError,
}


def typed_error(code: str, message: str, **kwargs: Any) -> KernelError:
    """The error for a kernel code: its typed class when it has one, otherwise a KernelError."""
    return _TYPED.get(code, KernelError)(code, message, **kwargs)


def retry_of(repeat: str) -> Retry:
    # A call that repeats as not_safe may have changed something: the client never sends it again
    # by itself. command_id and same_key calls answer the first answer again, so they are safe to
    # send again.
    return "never" if repeat == "not_safe" else "safe"


def failure_of(value: JsonValue) -> KernelError | None:
    """The error of an answer, or None when the error object does not have the kernel's shape."""
    if not isinstance(value, dict):
        return None
    code, message, data = value.get("code"), value.get("message"), value.get("data")
    if not isinstance(code, int) or isinstance(code, bool) or not isinstance(message, str):
        return None
    if not isinstance(data, dict):
        return None
    kind, retry, details = data.get("code"), data.get("retry"), data.get("details", {})
    retry_class = _RETRY_CLASSES.get(str(retry))
    if not isinstance(kind, str) or retry_class is None or not isinstance(details, dict):
        return None
    return typed_error(
        kind, message, outcome="answered", retry=retry_class, details=details, rpc_code=code
    )


_RETRY_CLASSES: Final[dict[str, Retry]] = {
    "never": "never",
    "safe": "safe",
    "after_reconcile": "after_reconcile",
}


def corrupt(reason: str) -> KernelError:
    return KernelError(
        "ERR_BLOB_CORRUPT", f"the blob could not be read back: {reason}", outcome="answered"
    )
