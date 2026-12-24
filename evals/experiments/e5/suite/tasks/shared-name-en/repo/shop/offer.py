"""Offers."""

from shop import rates


def without_tax(cents):
    """What is left of a price when the tax is taken out, in cents."""
    return cents * 100 // (100 + rates.RATE)
