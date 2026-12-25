"""Rules for the schema files together: unique names, references that resolve, no recursive types,
and unions whose variants can be told apart (ADR 0001)."""

from __future__ import annotations

from harness_dev.codegen_types import (
    Array,
    Fields,
    MapOf,
    Ref,
    Scalar,
    SchemaError,
    SchemaFile,
    Type,
    Union,
)


def check_set(schemas: tuple[SchemaFile, ...]) -> None:
    """Names are unique across all files, references resolve, and no type depends on itself."""
    owner: dict[str, SchemaFile] = {}
    for schema in schemas:
        for definition in schema.defs:
            if definition.name in owner:
                raise SchemaError(
                    schema.file,
                    f"/$defs/{definition.name}",
                    f"type name is used twice (also in {owner[definition.name].file})",
                )
            owner[definition.name] = schema
    by_file = {schema.file: schema for schema in schemas}
    edges: dict[str, set[str]] = {}
    for schema in schemas:
        for definition in schema.defs:
            pointer = f"/$defs/{definition.name}"
            targets = set()
            for ref in _refs_of(definition.body):
                target_file = ref.file or schema.file
                if target_file not in by_file:
                    raise SchemaError(
                        schema.file, pointer, f'reference to unknown file "{target_file}"'
                    )
                if ref.target not in {d.name for d in by_file[target_file].defs}:
                    raise SchemaError(
                        schema.file,
                        pointer,
                        f'reference to unknown type "{ref.target}" in {target_file}',
                    )
                targets.add(ref.target)
            edges[definition.name] = targets
    _check_acyclic(edges, owner)
    for schema in schemas:
        for definition in schema.defs:
            if isinstance(definition.body, Union):
                _check_variants(schema, definition.name, definition.body)


def _check_variants(schema: SchemaFile, name: str, union: Union) -> None:
    """The kind alone chooses the variant, so each variant requires its own fixed kind."""
    bodies = {definition.name: definition.body for definition in schema.defs}
    pointer = f"/$defs/{name}/oneOf"
    seen: dict[str, str] = {}
    for variant in union.variants:
        kind = _fixed_kind(bodies[variant], union.discriminator)
        if kind is None:
            raise SchemaError(
                schema.file,
                pointer,
                f'"{variant}" must require "{union.discriminator}" as a text with a const, '
                "and may not be null",
            )
        if kind in seen:
            raise SchemaError(
                schema.file, pointer, f'both "{seen[kind]}" and "{variant}" have the kind "{kind}"'
            )
        seen[kind] = variant


def _fixed_kind(body: Type, discriminator: str) -> str | None:
    if not isinstance(body, Fields) or body.nullable:
        return None
    for prop in body.properties:
        scalar = prop.type
        if prop.name == discriminator and prop.required and isinstance(scalar, Scalar):
            return scalar.const if isinstance(scalar.const, str) and not scalar.nullable else None
    return None


def _refs_of(node: Type) -> list[Ref]:
    if isinstance(node, Ref):
        return [node]
    if isinstance(node, Array):
        return _refs_of(node.items)
    if isinstance(node, Fields):
        return [ref for prop in node.properties for ref in _refs_of(prop.type)]
    if isinstance(node, MapOf):
        return _refs_of(node.value)
    if isinstance(node, Union):
        return [Ref(name) for name in node.variants]
    return []


def _check_acyclic(edges: dict[str, set[str]], owner: dict[str, SchemaFile]) -> None:
    state: dict[str, int] = {}

    def visit(name: str, trail: list[str]) -> None:
        if state.get(name) == 2:
            return
        if state.get(name) == 1:
            cycle = " -> ".join([*trail[trail.index(name) :], name])
            raise SchemaError(
                owner[name].file,
                f"/$defs/{name}",
                f"recursive types are not supported by the generators: {cycle}",
            )
        state[name] = 1
        for target in sorted(edges.get(name, ())):
            if target in edges:
                visit(target, [*trail, name])
        state[name] = 2

    for name in sorted(edges):
        visit(name, [])
