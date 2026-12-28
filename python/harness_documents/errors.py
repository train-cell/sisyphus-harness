"""Why a document could not be read. The words are for the model and for people."""

from __future__ import annotations


class DocumentFailure(Exception):
    """`code` is stable."""

    def __init__(self, code: str, why: str) -> None:
        super().__init__(why)
        self.code = code
        self.why = why


def broken(why: str) -> DocumentFailure:
    return DocumentFailure("ERR_DOCUMENT_BROKEN", why)


def too_large(why: str) -> DocumentFailure:
    return DocumentFailure("ERR_DOCUMENT_TOO_LARGE", why)
