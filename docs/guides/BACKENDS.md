# Backends: a command in a container, or on another computer

This guide covers the two backends that M8.2 builds first: Docker (`packages/backends`, organ `docker-backend`) and SSH (organ
`ssh-backend`). It says what runs today, what was tested and how, and what is open with its reason. ACP is built in the same run (`docs/guides/ACP.md`). The browser is row 17, built and tested in `packages/browser`; its guide is `BROWSER.md`, and its open items are written there.

## What a backend is

A backend is a place where a command of the model runs. It is never a way around a question: every command is asked for by the
kernel (`process_exec`, as an argv) before it starts, and it ends with the same receipt as a command of `bash`. Both backends are
off by default. Only the owner switches them on, with the flags `backend.docker` and `backend.ssh`. Each backend is an organ of kind
`backend`, which is host code of ring 1: a person installs it, and it is never installed by a model.

The base system prompt does not change with a backend. The tool of a backend is direct (not listed by name in the deferred list),
so the system text of a run is the same with the tool absent and with it on. The tool list of the request gains that one tool when
it is on; that is the feature.

## Docker

The decision is the organ's `packages/backends/organ/docker/entry.mjs`. From one request it returns the argv of `docker run`, the
argv of the removal, and the time limit, or it refuses with a code. It refuses:

- a folder that is not the project, a link that leads out of it, the home folder, the root, a folder above home, the Docker socket,
  a folder of keys (`.ssh`, `.gnupg`, `.aws`, `.docker`, `.kube`, `Library`);
- a device, `--privileged`, an added capability, a host network, a network other than `none`;
- a root user, an image without a digest, a name that is not plain, an option as the first word of the command;
- a time, a memory, a processor or a process count out of range, or a field that is not on the list.

A run always mounts only the workspace (read only unless the owner sets `access: write`), with `--network=none`, a non-root user,
a read-only root, all capabilities dropped, no new privileges, memory, processor and process limits, a `/tmp` in memory, and labels
that the removal finds. The container is removed by its name after the end, after a cancel, and after the time limit.

Tested: `packages/backends/test/docker-args.test.ts` (the argv and every refusal, with fake paths under `/Users/example`),
`packages/backends/test/docker-kernel.test.ts` (the real kernel, with a stand-in for the `docker` program: the question to the kernel,
the refusals before anything starts, a missing Docker, a failed command, a folder with a Greek name, a cancel, a time limit, and
the removal after each). Breaking the removal turns three of those tests red; breaking the missing-Docker check turns one red.

Not done: a real container run. No Docker daemon runs on this computer, and nothing is installed for a test, so the real run is
pending-live. The kernel also cannot start the container through its sandbox: the sandbox denies the Docker socket under `$HOME`
and any network except a loopback port of its proxy. A real run therefore needs a kernel change (Ring 0, not made here) that lets
exactly the approved program reach its socket.

## SSH

The decision is `packages/backends/organ/ssh/entry.mjs`. From one request it returns the argv of `ssh` and the time limit, or it
refuses. The argv uses the harness's own settings file (`-F`), its own known hosts file, `StrictHostKeyChecking=yes`,
`BatchMode=yes`, `IdentityAgent=none`, no agent or port forwarding, no control socket, no password, and never root as the user. The
remote command runs in one folder of the workspace given by the owner, with only the variables `LANG`, `LC_ALL` and `TERM` from a
list. The folder of keys and settings of the person is refused as a key, a settings file or a known hosts file.

Tested: `packages/backends/test/ssh-args.test.ts` (the argv and each of 26 refusals, with fake paths; 29 tests), and
`packages/backends/test/ssh-kernel.test.ts` (the refusal of the real key name, and the flow through the kernel, see below).

Probe, outside the kernel: a loopback `sshd` that the probe started as this user on 127.0.0.1 (port 2822, keys and config made in a
scratch folder), with the argv of the decision: the remote command `echo hello` returned exit 0 and `hello`; an empty known hosts
file was refused with `Host key verification failed` (exit 255). The probe ended its `sshd` by its pid. The probe is not part of the
test suite: it is evidence for the argv, not a test through the kernel.

Blocked: every SSH call through the kernel that names the harness's own key file is refused with `ERR_DENIED`. The kernel's rule
`key-files` (in `defaults/permissions/default.toml`) denies any argv that names `id_ed25519` or a path under `.ssh/`, and the
decision passes the identity file in argv. The rule is the owner's. It was not changed, the key was not renamed and it was not moved
into the settings file, because each of those would get around it. `packages/backends/test/ssh-kernel.test.ts` shows that refusal.
Its other tests run the path through the real kernel with a neutral identity file name in the test folder, which the rule does not
name. They show the flow (the question, the run, the receipt and the messages); they do not show that the real key may be
used. The owner decides how the harness key may be named in argv, or whether the rule takes an exception for it.

## Open

- The flags `backend.docker` and `backend.ssh` are declared in the organ manifests, but not yet in the flag list of `packages/cli`,
  and the tools are not yet wired into a run by `packages/cli/src/work/assemble.ts`. Both are outside this chunk. Until they are
  wired, the backends are off.
- The kernel cannot start a container or an SSH session through its sandbox (see above). Ring 0 change needed.
- Remote teardown: an SSH run is not ended on the other side when the run is cancelled or times out. Not built.
- A kill of the harness does not sweep the containers it made (label `harness.owner=harness`). Not built.
- The two-second check of the Docker daemon is not built; a daemon that does not answer ends at the run's time limit.
- A loopback proxy network for a container is not built; only `--network=none` exists.
