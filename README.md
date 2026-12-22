# Sisyphus (working name)

A small personal agent harness. It keeps a fast core, treats every other ability as a plugin,
measures its own work and undoes changes that do not help.

> **Status: under construction.** The build plan is [docs/PLAN.md](docs/PLAN.md); what works today,
> and how that was proven, is in [docs/EVIDENCE-LEDGER.md](docs/EVIDENCE-LEDGER.md).

This is an independent personal project. It is not a competing product and is not affiliated with
any provider. Names of other products appear only as plain references.

## Try it from a clone

You need Rust 1.95 or newer, Node 26, pnpm 12, Python 3.12, uv and git.

```bash
scripts/setup.sh        # installs pinned dependencies inside this folder
scripts/check.sh        # format, lint, types, tests, licenses, secrets, stub audit
```

Nothing is installed outside the folder, no account is needed and nothing is sent anywhere.

## Contributing and safety

Read [CONTRIBUTING.md](CONTRIBUTING.md) for the way of working and [SECURITY.md](SECURITY.md) for
private reports. The license is [MIT](LICENSE); reused code is listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
