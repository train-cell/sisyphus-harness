"""Receipts."""

from shop import rates


def line():
    """The last line of a receipt."""
    return f"tax {rates.RATE} %"
