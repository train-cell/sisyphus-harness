"""Cache keys for build outputs."""

import hashlib


def cache_key(project: str, source_digest: str, tool_version: str) -> str:
    material = f"{project}|{source_digest}|{tool_version}"
    return hashlib.sha256(material.encode("utf-8")).hexdigest()[:16]
