"""Invoices."""

from shop import rates


def total(cents):
    """With the tax, in cents."""
    return cents + cents * rates.RATE // 100
