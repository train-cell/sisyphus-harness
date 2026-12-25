"""The small model of a schema file that the dialect reader makes and the three generators use."""

from __future__ import annotations

from dataclasses import dataclass, field


class SchemaError(Exception):
    """A schema file is outside the dialect. Exit code 2 of the generator."""

    def __init__(self, file: str, pointer: str, message: str) -> None:
        super().__init__(f"{file} at {pointer or '/'}: {message}")
        self.file = file
        self.pointer = pointer


@dataclass(frozen=True)
class Ref:
    target: str
    file: str | None = None


@dataclass(frozen=True)
class Scalar:
    kind: str
    nullable: bool = False
    const: str | int | float | bool | None = None
    enum: tuple[str, ...] | None = None
    error_code: str | None = None
    min_length: int | None = None
    max_length: int | None = None
    pattern: str | None = None
    format: str | None = None
    minimum: float | None = None
    maximum: float | None = None
    exclusive_minimum: float | None = None


@dataclass(frozen=True)
class Array:
    items: Type
    nullable: bool = False
    min_items: int | None = None
    max_items: int | None = None
    unique: bool = False


@dataclass(frozen=True)
class AnyJson:
    """Any JSON value, `null` included. With `object_only` it is a free object: `{"type": "object",
    "x-any": true}`."""

    object_only: bool = False


@dataclass(frozen=True)
class Property:
    name: str
    type: Type
    required: bool


@dataclass(frozen=True)
class Fields:
    properties: tuple[Property, ...]
    nullable: bool = False


@dataclass(frozen=True)
class MapOf:
    value: Type
    key_pattern: str | None = None
    nullable: bool = False


@dataclass(frozen=True)
class Union:
    variants: tuple[str, ...]
    discriminator: str


Type = Ref | Scalar | Array | AnyJson | Fields | MapOf | Union


@dataclass(frozen=True)
class Definition:
    name: str
    file: str
    body: Type
    synthetic: bool = False


@dataclass(frozen=True)
class SchemaFile:
    name: str
    file: str
    title: str
    description: str
    version: str
    defs: tuple[Definition, ...]
    raw: str = field(repr=False)
