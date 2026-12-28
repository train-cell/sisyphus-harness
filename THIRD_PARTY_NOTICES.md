# Third-Party Notices

Generated from `reuse/MANIFEST.toml` by `scripts/licenses.py --write-notices`.

This file covers code that was copied, changed or ported into this repository. Unmodified
dependencies keep their own license files in their packages.

## pi

- Source: https://github.com/earendil-works/pi
- Commit: `12bc72fe59d0c859a9e7f90e0827c92397582ec8`
- License: MIT

| Our file | Original file | Use | Changes |
|---|---|---|---|
| `vendor/pi-agent/CHANGES.md` | `packages/agent` | changed | Written by this project: the list of the changes to the vendored files. |
| `vendor/pi-agent/package.json` | `packages/agent/package.json` | changed | Our package name, one entry point and one dependency. |
| `vendor/pi-agent/src/agent-loop.ts` | `packages/agent/src/agent-loop.ts` | changed | Comments for a stricter compiler, and one hook that refuses a whole batch of tool calls. See vendor/pi-agent/CHANGES.md. |
| `vendor/pi-agent/src/index.ts` | `packages/agent/src/index.ts` | changed | Exports only the vendored files. |
| `vendor/pi-agent/src/stream-fn.ts` | `packages/agent/src/stream-fn.ts` | changed | Only a header with the origin. |
| `vendor/pi-agent/src/types.ts` | `packages/agent/src/types.ts` | changed | No type from pi-schema, and the type of the hook that refuses a batch. See vendor/pi-agent/CHANGES.md. |
| `vendor/pi-agent/test/agent-loop.test.ts` | `packages/agent/test/agent-loop.test.ts` | changed | The schema builders come from a file of ours, and the file is not type checked. See vendor/pi-agent/CHANGES.md. |

```text
MIT License

Copyright (c) 2026 Earendil Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Assets

| Files | Origin | License |
|---|---|---|
| `apps/desktop/src-tauri/icons/*.png` | made for this project | MIT |
| `apps/web/src/mobile/public/icon.svg` | made for this project | MIT |
| `apps/web/src/mobile/public/icons/icon-192.png` | made for this project | MIT |
| `apps/web/src/mobile/public/icons/icon-512.png` | made for this project | MIT |
| `docs/assets/banner.svg` | made for this project | MIT |
| `docs/assets/social-preview.png` | made for this project | MIT |
| `evals/experiments/*.csv` | made for this project | MIT |
| `packaging/tests/ledgers/*.sqlite.gz` | made for this project | MIT |
