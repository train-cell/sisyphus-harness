"""Ledger balances. Entries are (kind, amount) pairs; amounts are whole units."""


def balance(entries: list[tuple[str, int]]) -> int:
    total = 0
    for kind, amount in entries:
        if kind == "credit":
            total += amount
        elif kind == "debit":
            total -= amount
        else:
            raise ValueError(f"unknown kind {kind}")
    return total
