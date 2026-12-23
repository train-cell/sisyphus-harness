"""Text helpers for the search index."""


def normalise(text: str) -> str:
    return " ".join(text.split())
