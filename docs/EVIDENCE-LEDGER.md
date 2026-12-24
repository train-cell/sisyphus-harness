# Evidence ledger

Every claim has one label: `verified-live`, `tested-isolated`, `checked-statically`, `failed`,
`rolled-back` or `pending`. Results on replayed models are `tested-isolated`, never `verified-live`.

| Chunk | Claim | Label | Command | Result | Commit |
| ----- | ----- | ----- | ------- | ------ | ------ |
| M0.1 | Repository, policies, one check command, plan trace and landing tools | tested-isolated | `scripts/check.sh --full` | 16 steps passed, 5 not applicable, 536 tests passed | 65ff4744988c |
| M0.2 | 16 contracts with one validator behavior in Rust, TypeScript and Python | tested-isolated | `scripts/check.sh --full` | 16 steps passed, 5 not applicable, 805 tests passed | a35b09cf5808 |
| M0.3 | test kit with replayed model answers, network guard, mock gateway, crash points and the offline demo | tested-isolated | `scripts/check.sh --full` | 17 steps passed, 4 not applicable, 1257 tests passed | 17027ce85982 |
| M0.5 | 36 tasks with graders whose verdict the judged code cannot write | tested-isolated | `scripts/check.sh --full` | 18 steps passed, 3 not applicable, 2236 tests passed | 06ad820a909b |
| M0.4 | runs any arm in an isolated folder, journals every attempt and grades it without trusting the arm | tested-isolated | `scripts/check.sh --full` | 18 steps passed, 3 not applicable, 3209 tests passed | a18303f66ccd |
| M1.1 | ledger, store and kernel survive a kill at every point without a lost or doubled effect | tested-isolated | `scripts/check.sh --full` | 18 steps passed, 3 not applicable, 4209 tests passed | dd2b2bf26526 |
| M1.3 | a run goes from its contract to its receipt, and nothing that may have happened is done twice | tested-isolated | `scripts/check.sh --full` | 18 steps passed, 3 not applicable, 4665 tests passed | 678b80a8febb |
| M0.6 | the Arena compares arms honestly: a worse one fails, a false win is not shown, and a second replay agrees | tested-isolated | `scripts/check.sh --full` | 18 steps passed, 3 not applicable, 5141 tests passed | 03b54c93fd99 |
| gate-M0 | a gate opens only when its checks ran on this very commit, with the network and without it | tested-isolated | `scripts/check.sh --full` | 19 steps passed, 3 not applicable, 5199 tests passed | bd7ae03ae9cc |
| M1.4 | the prompt prefix stays the same for fifty turns, a compaction loses nothing that is pinned, and tokens are counted in a process that cannot hold the kernel | tested-isolated | `scripts/check.sh --full` | 19 steps passed, 3 not applicable, 5533 tests passed | 410c420d1424 |
| M6.3 | speech becomes text and text becomes speech on this computer, Greek and English, and the sound is gone afterwards | tested-isolated | `scripts/check.sh --full` | 19 steps passed, 3 not applicable, 5659 tests passed | 7fd53ff1fd22 |
| M1.2 | rules, the sandbox, secrets, approvals and the guards of the kernel hold, and no program of ours signals one of the person | tested-isolated | `scripts/check.sh --full` | 19 steps passed, 3 not applicable, 6249 tests passed | 2a8b8d7b4e98 |
| M1.5 | six tools, code mode, deferred tools and MCP servers work over the real kernel, and no path leads out of the project | tested-isolated | `scripts/check.sh --full` | 20 steps passed, 2 not applicable, 6549 tests passed | df9c1dd92936 |
| M1.7 | hooks run in the sandbox of the kernel, only after the owner has approved them, and a guard that fails refuses | tested-isolated | `scripts/check.sh --full` | 20 steps passed, 2 not applicable, 6905 tests passed | 6d631830ec95 |
| M1.6 | edits by anchors, a graph of the code and language servers in the sandbox; a change of many files is made in all of them or in none | tested-isolated | `scripts/check.sh --full` | 20 steps passed, 2 not applicable, 7090 tests passed | 930b34fc0653 |
| M3.1 | the memory keeps what a person said with its source, forgets for good, and finds old conversations and skills by their words | tested-isolated | `scripts/check.sh --full` | 20 steps passed, 2 not applicable, 7542 tests passed | f3da61a8bcf5 |
| M3.2 | a search over old conversations finds Greek and English words, says whose words they are, and shows no trial of the harness | tested-isolated | `scripts/check.sh --full` | 20 steps passed, 2 not applicable, 7542 tests passed | 9e24d8d31bc0 |
| M3.4 | the AI gets a short list of skills that always fits its limit, the right skill is found by the words of a request in Greek and English, and a skill that nobody uses is put aside | tested-isolated | `scripts/check.sh --full` | 20 steps passed, 2 not applicable, 7547 tests passed | 1859fc5c0213 |
| M3.6 | a good session of a strong model becomes a tested skill for a small one: the small model has to pass with it on a fresh copy, without the solution standing in the skill, and what every trial costs is counted | tested-isolated | `scripts/check.sh --full` | 20 steps passed, 2 not applicable, 7621 tests passed | 4d3fc6541040 |
| M6.1 | jobs of the calendar: each planned moment begins once, is skipped with a reason or is found again after a crash, and no job wakes a computer that is busy, hot or on a low battery | tested-isolated | `scripts/check.sh --full` | 20 steps passed, 2 not applicable, 8096 tests passed | 1dc342cf93fd |
| M1.9 | one kernel, a command line that does the whole work from the first start to the way back, a terminal interface, and the hardware bench that says how much this computer can do at once | tested-isolated | `scripts/check.sh --full` | 20 steps passed, 2 not applicable, 8885 tests passed | c28846286520 |
| M3.3 | a correction becomes a lesson that is replayed without and with it, and only a candidate that helps goes to the store | tested-isolated | `scripts/check.sh --full` | 20 steps passed, 2 not applicable, 9148 tests passed | e8863f2efda9 |
