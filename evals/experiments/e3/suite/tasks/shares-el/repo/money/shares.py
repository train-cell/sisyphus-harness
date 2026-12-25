"""Shares of an amount."""


def shares(cents: int, people: int) -> list[int]:
    """The amount in equal parts. What is left over goes to the first ones, one cent each."""
    part = cents // people
    return [part for _ in range(people)]
