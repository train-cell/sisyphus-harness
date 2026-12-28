"""The software bill of materials of a release: CycloneDX 1.5 from the lock files (plan §16.6).

The packages come from the same functions that `scripts/licenses.py` uses (`harness_dev.packages`),
so the two lists agree by construction. The desktop app's Cargo lock file counts when it is there:
`cargo metadata` reads every `apps/*/Cargo.toml`.
"""

from __future__ import annotations

import hashlib
import json
import sys
import uuid
from pathlib import Path
from typing import Any

from contents import Refused


def _packages_module(root: Path) -> Any:
    scripts = root / "scripts"
    if not (scripts / "harness_dev" / "packages.py").is_file():
        raise Refused("ERR_SBOM", f"{scripts} has no harness_dev: the licence gate is missing")
    if str(scripts) not in sys.path:
        sys.path.insert(0, str(scripts))
    import harness_dev.packages as packages

    return packages


def packages_of(root: Path) -> list[Any]:
    """Every dependency of the three languages, once each, sorted by label."""
    module = _packages_module(root)
    found = {
        item.label: item
        for item in [
            *module.cargo_packages(root),
            *module.npm_packages(root),
            *module.python_packages(root),
        ]
    }
    return [found[label] for label in sorted(found)]


_PURL = {"cargo": "cargo", "npm": "npm", "python": "pypi"}


def _purl(item: Any) -> str:
    name = item.name
    if item.ecosystem == "npm" and name.startswith("@"):
        scope, _, bare = name.partition("/")
        name = f"%40{scope[1:]}%2F{bare}"
    elif item.ecosystem == "python":
        name = name.lower().replace("_", "-")
    return f"pkg:{_PURL[item.ecosystem]}/{name}@{item.version}"


def _licence(text: str | None) -> dict[str, Any]:
    if not text:
        return {"license": {"name": "NOASSERTION: the package metadata has no licence"}}
    if any(word in text for word in (" OR ", " AND ", " WITH ", "/")):
        return {"expression": text}
    if all(ch.isalnum() or ch in ".-+" for ch in text):
        return {"license": {"id": text}}
    return {"license": {"name": text}}


def not_read_here(root: Path) -> list[str]:
    """Locked packages for other systems: listed in the SBOM, with no licence read here."""
    return list(_packages_module(root).not_installed_here(root))


def _component_of_label(label: str) -> dict[str, Any]:
    ecosystem, _, rest = label.partition(":")
    name, _, version = rest.rpartition("@")
    purl_name = name.replace("@", "%40").replace("/", "%2F") if ecosystem == "npm" else name
    purl = f"pkg:{_PURL[ecosystem]}/{purl_name}@{version}"
    return {
        "type": "library",
        "bom-ref": purl,
        "name": name,
        "version": version,
        "purl": purl,
        "licenses": [{"license": {"name": "NOASSERTION: installed on another system"}}],
        "properties": [{"name": "harness:licence-read", "value": "no, not installed here"}],
    }


def key_of(ecosystem: str, name: str, version: str) -> tuple[str, str, str]:
    """A package as the lists of the archive and of the SBOM both take it: the version counts,
    because a crate can be locked twice and only one of the two versions is linked."""
    return (ecosystem, name.lower().replace("_", "-") if ecosystem == "python" else name, version)


def build_sbom(
    root: Path, version: str, stamp: str, shipped: set[tuple[str, str, str]] | None = None
) -> dict[str, Any]:
    """The components of the release: every package of the licence gate. `shipped` holds the
    (ecosystem, name) pairs that are inside the archive; every other one is for building only."""
    inside = shipped or set()
    components = []
    for item in packages_of(root):
        in_archive = key_of(item.ecosystem, item.name, item.version) in inside
        components.append(
            {
                "type": "library",
                "bom-ref": _purl(item),
                "name": item.name,
                "version": item.version,
                "purl": _purl(item),
                "licenses": [_licence(item.license)],
                "properties": [
                    {
                        "name": "harness:in-archive",
                        "value": "yes" if in_archive else "no, for building only",
                    }
                ],
            }
        )
    known = {key_of(item.ecosystem, item.name, item.version) for item in packages_of(root)}
    unknown = sorted(inside - known)
    if unknown:
        raise Refused("ERR_SBOM", f"in the archive and not known to the licence gate: {unknown}")
    components += [_component_of_label(label) for label in not_read_here(root)]
    digest = hashlib.sha256(json.dumps(components, sort_keys=True).encode("utf-8")).hexdigest()
    return {
        "bomFormat": "CycloneDX",
        "specVersion": "1.5",
        "serialNumber": f"urn:uuid:{uuid.UUID(digest[:32])}",
        "version": 1,
        "metadata": {"timestamp": stamp, "component": {"type": "application", "name": version}},
        "components": components,
    }
