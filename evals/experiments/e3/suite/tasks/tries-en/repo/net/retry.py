"""When a request is sent again."""

MOST_TRIES = 3
FIRST_WAIT_S = 1.0


def waits() -> list[float]:
    """Seconds before each new try. Each wait is twice as long as the one before."""
    return [FIRST_WAIT_S * 2**number for number in range(MOST_TRIES - 1)]
