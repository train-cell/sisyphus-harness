"""Splits one CSV line into fields."""


def parse_line(line: str) -> list[str]:
    return [field.strip() for field in line.split(",")]
