"""Protocol version and negotiation (plan H1): another major is refused, the lower minor is used."""

from __future__ import annotations

from dataclasses import dataclass

from harness_protocol.errors import ContractError, ErrorCode


@dataclass(frozen=True)
class ProtocolVersion:
    major: int
    minor: int


# Must equal the `x-version` of schemas/rpc.schema.json (major and minor). A test checks it.
PROTOCOL_VERSION: ProtocolVersion = ProtocolVersion(major=1, minor=0)


def negotiate(client: ProtocolVersion, server: ProtocolVersion) -> ProtocolVersion:
    """Both sides speak the lower minor of one major. Other majors are refused before any write."""
    if client.major != server.major:
        raise ContractError(
            ErrorCode.PROTOCOL_VERSION,
            "",
            f"client major {client.major} does not match server major {server.major}",
        )
    return ProtocolVersion(major=server.major, minor=min(client.minor, server.minor))
