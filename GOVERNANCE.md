# Governance

This is a personal project that is shared with others. The owner decides about scope, releases and
everything in Ring 0 (`policy/ring0.toml`).

| Role        | May do                                            |
| ----------- | ------------------------------------------------- |
| Owner       | Merge, release, seal Ring 0, change this file     |
| Maintainer  | Review and merge changes outside Ring 0           |
| Contributor | Propose changes, report problems, submit evidence |

- Decisions about trust, compatibility, cost or privacy get a short record in `docs/decisions/`.
- Evidence that comes with a contribution is repeated by our own checks. Submitted numbers are never
  trusted as they are.
- Builds from forks are untrusted: read-only rights, synthetic providers, no secrets, no signing.
- Programs may open at most two pull requests per author and week, each for one reproduced problem.
- A change that adds a network connection, a permission or always-visible prompt text needs a
  maintainer's explicit approval, whatever the checks say.
