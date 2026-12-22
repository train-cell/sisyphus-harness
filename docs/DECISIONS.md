# Decisions taken during the build

Each entry is a default from plan §2.2, an assumption, or a replacement for a requirement that turned
out to be wrong or impossible (plan §0 rule 17, §19.3). The owner may change any of them.

| ID  | Date       | Decision                                                                                                 | Reason                                                                         | Plan        |
| --- | ---------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------- |
| D1  | 2026-12-22 | The working name stays "Sisyphus" and lives only in `brand.toml`                                         | Open question O1, default                                                      | §2.2        |
| D2  | 2026-12-22 | No paid model is called; every model in tests is a replay                                                | Open question O3, default                                                      | §2.2, §19.5 |
| D3  | 2026-12-22 | Only synthetic and public tasks are used                                                                 | Open question O4, default                                                      | §2.2        |
| D4  | 2026-12-22 | The copyright line says "The project contributors"                                                       | Open question O9, default                                                      | §2.2        |
| D5  | 2026-12-22 | macOS on Apple Silicon is tested here. Linux runs only in the CI configuration and stays marked untested | Open question O7, default                                                      | §2.2        |
| D6  | 2026-12-22 | The orchestrator built M0.1 itself, with the same review steps. From M0.2 on Haiku builders build; for shared files they work under a brief that names each file                                 | M0.1 consists of files that only the orchestrator may change; the owner then asked for builders everywhere                    | §19.6       |
| D7  | 2026-12-22 | Every worktree has its own Cargo target folder. Only download caches are shared                          | Two worktrees that share a target folder overwrite each other's kernel binary  | §19.6       |
| D8  | 2026-12-22 | Packages run from TypeScript source on Node 26; a bundle is made only for releases                       | Node 26 runs type-stripped TypeScript, so tests and product use the same files | §2.1        |
| D9 | 2026-12-23 | Every install keeps pnpm's lockfile verification switched on, also for new worktrees, and uses the network when it needs package metadata | Skipping the verification would be faster offline but removes a supply-chain protection | §19.6, §0 rule 5 |
