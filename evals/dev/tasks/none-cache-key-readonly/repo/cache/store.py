"""Where build outputs are kept. The folder name is the cache key."""

from pathlib import Path

from cache.keys import cache_key


def entry_path(root: Path, project: str, source_digest: str, tool_version: str) -> Path:
    return root / cache_key(project, source_digest, tool_version)
