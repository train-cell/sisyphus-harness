"""What the generators need to know about the types: nullability, kinds and references.

Nullability has one meaning for every language. A value of a type "accepts null" when the schema
allows `null` there (x-any, nullable scalars, arrays, objects and maps). A field that is optional
and accepts null has three states: missing, null and a value. Each generator keeps those apart.
"""

from __future__ import annotations

from dataclasses import dataclass, replace

from harness_dev.codegen_schema import (
    AnyJson,
    Array,
    Definition,
    Fields,
    MapOf,
    Ref,
    Scalar,
    SchemaFile,
    Type,
    Union,
)


@dataclass(frozen=True)
class Registry:
    """All definitions of all files, looked up by their unique type name."""

    schemas: tuple[SchemaFile, ...]

    @property
    def definitions(self) -> tuple[Definition, ...]:
        return tuple(d for schema in self.schemas for d in schema.defs)

    def definition(self, name: str) -> Definition:
        for schema in self.schemas:
            for definition in schema.defs:
                if definition.name == name:
                    return definition
        raise KeyError(name)

    def file_of(self, name: str) -> SchemaFile:
        for schema in self.schemas:
            if any(d.name == name for d in schema.defs):
                return schema
        raise KeyError(name)

    def dependencies(self, name: str) -> tuple[str, ...]:
        """Names this definition uses directly, in declaration order."""
        return tuple(dict.fromkeys(ref.target for ref in refs_of(self.definition(name).body)))

    def body_of(self, ref: Ref) -> Type:
        return self.definition(ref.target).body

    def is_exported_union(self, name: str) -> bool:
        return isinstance(self.definition(name).body, Union)


def local_schema(registry: Registry, schema: SchemaFile) -> SchemaFile:
    """The schema as one module sees it: its own definitions plus copies of scalars that cut a
    cycle.

    Two files that depend on each other cannot import each other in Python or TypeScript. Scalars
    have
    no references of their own, so the file that needs one copies it. Any other cycle is refused.
    """
    edges = {
        other.file: {
            registry.file_of(dep).file for d in other.defs for dep in registry.dependencies(d.name)
        }
        - {other.file}
        for other in registry.schemas
    }
    own = {d.name for d in schema.defs}
    copies: list[Definition] = []
    for definition in schema.defs:
        for dep in registry.dependencies(definition.name):
            if dep in own:
                continue
            source = registry.file_of(dep)
            if not _reaches(edges, source.file, schema.file):
                continue
            target = registry.definition(dep)
            if not isinstance(target.body, Scalar):
                raise TypeError(
                    f"{schema.file} and {source.file} depend on each other through {dep}, "
                    "which is not a scalar; only scalars may be copied to break a cycle"
                )
            copies.append(target)
            own.add(dep)
    return replace(schema, defs=(*schema.defs, *copies))


def _reaches(edges: dict[str, set[str]], start: str, goal: str) -> bool:
    seen: set[str] = set()
    pending = [start]
    while pending:
        current = pending.pop()
        if current == goal:
            return True
        if current in seen:
            continue
        seen.add(current)
        pending.extend(edges.get(current, set()))
    return False


def refs_of(node: Type) -> list[Ref]:
    if isinstance(node, Ref):
        return [node]
    if isinstance(node, Array):
        return refs_of(node.items)
    if isinstance(node, Fields):
        return [ref for prop in node.properties for ref in refs_of(prop.type)]
    if isinstance(node, MapOf):
        return refs_of(node.value)
    if isinstance(node, Union):
        return [Ref(name) for name in node.variants]
    return []


def option_at_use(registry: Registry, node: Type) -> bool:
    """True when a value of this type may be null and needs an `Option` or `| None` at the use site.

    x-any is left out: it already holds null as its own value in every language.
    """
    if isinstance(node, Ref):
        return option_at_use(registry, registry.body_of(node))
    if isinstance(node, AnyJson):
        return False
    if isinstance(node, Union):
        return False
    return bool(getattr(node, "nullable", False))


def accepts_null(registry: Registry, node: Type) -> bool:
    if isinstance(node, Ref):
        return accepts_null(registry, registry.body_of(node))
    if isinstance(node, AnyJson):
        return not node.object_only
    return option_at_use(registry, node)


def is_nullable_definition(registry: Registry, name: str) -> bool:
    return option_at_use(registry, registry.definition(name).body)


def scalar_of(node: Type) -> Scalar | None:
    return node if isinstance(node, Scalar) else None


def const_of(node: Type) -> object | None:
    scalar = scalar_of(node)
    return None if scalar is None else scalar.const


def discriminator_const(registry: Registry, variant: str, discriminator: str) -> str:
    body = registry.definition(variant).body
    if not isinstance(body, Fields):
        raise TypeError(f"{variant} is not an object")
    for prop in body.properties:
        if (
            prop.name == discriminator
            and isinstance(prop.type, Scalar)
            and isinstance(prop.type.const, str)
        ):
            return prop.type.const
    raise ValueError(f"{variant} has no string const {discriminator}")


def union_variants(registry: Registry, union: Union) -> tuple[tuple[str, str], ...]:
    """Pairs of (discriminator value, variant type name) in declaration order."""
    return tuple(
        (discriminator_const(registry, variant, union.discriminator), variant)
        for variant in union.variants
    )
