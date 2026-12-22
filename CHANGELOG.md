# Changelog

All notable changes are listed here. The project uses semantic versions; the plugin SDK, the JSON
output and the protocol have their own version numbers.

## Unreleased

- Repository skeleton, license gate, private-data scan, stub audit, plan trace and check command.

## Public contracts

This is the one list of changes for everything that other programs read or write: the CLI JSON, the HTTP
interface, the event stream and the plugin manifests. Their types are in `schemas/`, and
`schemas/README.md` says which change needs which version.

### Contracts 1.0.0 (unreleased)

First version, protocol 1.0. It may still change until the first release.

- **CLI JSON:** `ResultReceipt`, `TaskContract`, `RouteDecision` and `RpcError`.
- **HTTP:** the JSON-RPC messages `RpcRequest`, `RpcSuccess`, `RpcFailure` and `Handshake`. One message has at
  most 4 MiB, and a number has at most 1,000 characters.
- **Events:** `RunEvent`, inside an `RpcNotification`, and `ReplayCursor` to continue after a lost connection.
- **Plugin manifests:** `OrganManifest`, `HookManifest` and `ArtifactManifest`.
