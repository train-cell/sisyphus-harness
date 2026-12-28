# A second look at each pull request

`ci-file` prints a file for GitHub Actions or for GitLab. With it a model reads each pull request before a person does, with
[`check-changes`](CLI.md#a-second-look-at-your-own-changes). What it finds stands in the log of the job, and the job is red when something important
was found. It writes no comment, approves nothing and changes nothing.

<!-- check: help it needs the address and the digest of a release of yours; the test packages/cli/test/ci-file.test.ts reads both files and runs their script -->
```bash
sisyphus ci-file github --release https://files.example.org/release --sums SHA256 \
  --model openai/MODEL --price 2.50,0.25,15 > .github/workflows/second-look.yml
sisyphus ci-file gitlab --release https://files.example.org/release --sums SHA256 \
  --model anthropic/MODEL --price 3,0.30,15 --max-cost 0.50
```

The prices are examples. Take those of your model from the page of its provider.

## What it needs

| What | Where it comes from |
|---|---|
| The program | A release of your own, at an address that the runner can reach. There is no published one ([INSTALL](INSTALL.md)). `--sums` is the SHA-256 of its file `SHA256SUMS`, which has the digests of all the others. When one differs, nothing of it is started |
| A Mac with Apple silicon | A release runs only there today. GitHub has such runners. For GitLab the file asks for one with the tag `macos` |
| The key of the provider | The secrets of that place, under the name `HARNESS_MODEL_KEY`. In GitLab: masked and hidden. It never stands in the file |

## What it costs

One look for each push to a pull request. `--max-cost` is the most that one look may cost, 1 dollar without it
([source](../../packages/cli/src/commands/ci-file.ts)), and the kernel holds the run to it. A newer push ends the look at the older one. The minutes of the runner come on top, and a Mac
costs more of them than Linux: see the prices of that place.

## What it can see and do

- The job may read the repository and nothing else. The file names no right to write, and the program gets no token of that place.
- The change and the files around it go to the provider that you name. A file that the rules close, such as `.env`, does not.
- A pull request from a fork is not read. It gets no secrets there, so nobody from outside can spend your money.
- Whoever may push a branch to the repository can change this file in their pull request, and so use the key. That is so for every secret of
  a repository.
- What a model writes into the log at GitHub is text and no order: the script switches the orders of a log (`::`) off while it runs.
- `AGENTS.md` and `REVIEW.md` come from the pull request itself. When it changes them, the log says so.
- At the end the key is taken out of the kernel again, also when the look has failed. On a runner of your own the program and its folder stay in
  the temporary folder until you empty it.

## What was tried

The tests read both files as YAML, check the rights, and run the script of each in a shell with a release on a disk, also with a wrong digest. Neither
file has run at GitHub or at GitLab yet.
