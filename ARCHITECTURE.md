# Architecture

One small, fast agent core. Every other ability is a plugin that can be switched on, measured,
improved or removed. The full design is in [docs/PLAN.md](docs/PLAN.md) §5; this page is the map.

```text
Surfaces      terminal, headless JSON, web, mobile, desktop, optional channels, editors
Runtime       TypeScript: agent loop, context, tools, router, hooks, plugins, local web API
Trust kernel  Rust (Ring 0): permissions, sandbox, secrets, approvals, budgets, ledger, artifacts
Learning      Python: arena and graders (Ring 0), evolution engine, memory, voice
```

Rules that shape the code:

- **One writer.** Only the kernel writes the database, manifests, locks and secrets. Other parts
  speak JSON-RPC 2.0 with it over a local socket.
- **One contract source.** `schemas/` generates the Rust, TypeScript and Python types.
- **One run, one history.** Every surface shows the same run and closing a window only detaches it.
- **The judge is out of reach.** Whoever proposes a change cannot edit the tests, limits or
  rollback that judge it. `policy/ring0.toml` lists those files.

| Folder                    | Language         | Job                                                                   |
| ------------------------- | ---------------- | --------------------------------------------------------------------- |
| `crates/`                 | Rust             | Trust kernel (Ring 0), edits, code index and token counting (Ring 1)  |
| `packages/`               | TypeScript       | Runtime, tools, router, orchestration, command line, web API, plugins |
| `python/`                 | Python           | Evaluation (Ring 0), evolution, memory, voice                         |
| `apps/`                   | TypeScript, Rust | Web pages and desktop shell                                           |
| `evals/`                  | mixed            | Tasks, contracts and experiments                                      |
| `defaults/`, `templates/` | text             | Default skills, profiles and rules; plugin templates                  |
| `scripts/`                | Bash, Python     | The check command, code generation, plan trace                        |
