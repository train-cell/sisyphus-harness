# Programs: let a program of yours use the harness

A program that you write can give the harness a task, follow it, show its questions to a person, stop it and read its receipt. This page has one
such program twice, in [TypeScript](programs/first.ts) and in [Python](programs/first.py). Both are run by a test, against the real program and
kernel, so what stands here works in this version.

**Με λίγα λόγια.** Ένα δικό σου πρόγραμμα μπορεί να δώσει μια εργασία, να βλέπει τι γίνεται, να σου δείχνει τις ερωτήσεις της, να τη σταματήσει
και να διαβάσει την απόδειξη. Εδώ είναι ένα έτοιμο παράδειγμα σε TypeScript και ένα σε Python. Το «ναι» σε μια ερώτηση το λες πάντα εσύ: το
πρόγραμμα δείχνει όλη την ερώτηση και μεταφέρει μόνο ό,τι πληκτρολογείς.

## Which way

| You want | Use | What it can |
| --- | --- | --- |
| To put a line into a script | `sisyphus run --json`, `sisyphus history --json` ([CLI.md](CLI.md)) | what the command can. The easiest way, and often enough |
| A program that speaks the OpenAI API already, or one that you trust less | `sisyphus gateway` ([GATEWAYS.md](GATEWAYS.md)) | gives tasks with a token of its own, which you take back when you like. It answers no question and reads no other run |
| A program of your own that shows what happens and asks its person | **this page** | what you can at the page in the browser |

## Try it

Nothing is published on npm or PyPI. You need a checkout in which the harness works ([CONTRIBUTE.md](CONTRIBUTE.md)), with a model set up, and the
page built once:

<!-- check: reason it builds the page of this checkout, and then calls the model that is set up; packages/cli/test/programs-guide.test.ts runs both programs with a played model -->
```bash
pnpm --filter @harness/web build
node docs/guides/programs/first.ts ~/my-project "Τι κάνει αυτό το project;"
.venv/bin/python docs/guides/programs/first.py ~/my-project "Τι κάνει αυτό το project;"
```

Copy one of them and change it. A program outside of the checkout names the client by its path: in TypeScript with
`import { KernelClient } from "/path/to/checkout/packages/protocol/src/index.ts"` (Node 26, which [this project needs](../../package.json), reads it as it is), in Python with
`PYTHONPATH=/path/to/checkout/python`. The two clients follow the kernel of their own checkout. A kernel that speaks another version of the protocol refuses them and says so.

## The six steps

1. **Open the local address.** The program starts `sisyphus web --port 0 --json --print-code --stop-when-stdin-closes` as its child. The first line
   that it prints has the address and a code. The address ends with the program, also when the program is killed. With `-C` it sees one project and
   no other.
2. **Sign in.** The code opens one session, once, within ten minutes. The session is a cookie and a word that goes with every change
   (`X-CSRF-Token`). Every change also says from where it comes (`Origin`). A session ends after twelve hours, and with its address.
3. **Begin.** `POST /api/v1/runs`. A worker of its own does the task, so it goes on when your program ends.
4. **Follow it** with the client of the kernel. In TypeScript `follow()` gives each event once and in order, also when the connection was lost:

<!-- check: reason a part of programs/first.ts, which packages/cli/test/programs-guide.test.ts runs; it compares this block with the file -->
```ts
for await (const { event_type, payload } of kernel.follow(run_id, 0)) {
  if (event_type === "token_delta") process.stdout.write(shown(payload.text));
  if (event_type === "tool_start") console.log(`\n… ${shown(payload.summary)}`);
  if (event_type === "approval_needed") await ask(String(payload.approval_id));
}
```

   The Python client has no `follow()`. It asks for the events after the last one that it has seen, and for the receipt to know when to end.

5. **Ask the person.** An event `approval_needed` names a question. The program shows its summary and its whole payload, and sends what the person
   says. The digest and the revision of what they saw go along, so a yes never counts for another question:

<!-- check: reason a part of programs/first.py, which packages/cli/test/programs-guide.test.ts runs; it compares this block with the file -->
```python
        address.post(
            f"/approvals/{approval_id}/{word}",
            {
                "expected_revision": approval["decision_revision"],
                "payload_sha256": approval["payload_sha256"],
            },
        )
```

6. **Stop, or read the receipt.** `run.cancel` stops the run with everything below it. `run.receipt` gives how it ended (`terminal_state`), the
   checks with their results, and what it used. It is `null` until the run has ended. What the model says about its work is no receipt.

All routes and their fields stand in [API.md](API.md). The methods of the kernel stand in the
[table of the client](../../packages/protocol/src/client/methods.ts), and the client checks what you send and what comes back.

## What it may do, and how it gets its keys

- **The code of the address** opens a session that can do what you can at the page. Your program gets it because it has started the command as you.
- **The two tokens of the kernel** stand in the folder `run` of the home of the app, readable for your account only, and are new at every start of the
  kernel. The clients read them by themselves. As `system`, which both examples use, nobody can answer a question. As `owner` a program can, so it
  asks for that only when it has a reason.
- **A run of a program is a run like yours:** the same rules, limits, sandbox, budget and record. `sisyphus history` shows it.

Your program can not:

- **say yes to the program of somebody else.** The address refuses it with `ERR_NEEDS_TERMINAL`: you do that at a terminal.
- **give a run more than the rules allow.** What they refuse is no question, so there is nothing to say yes to.
- **change what has happened.** The kernel has no method that changes an event or a receipt afterwards.
- **do a thing twice by asking twice.** The same `command_id` is the same command. The same one with another content is refused.

**What this does not hold against:** a program that runs under your account can read what you can read, and so also the token of the owner. The kernel
cannot tell it from you ([RING0-REVIEW.md](RING0-REVIEW.md)). Do not start a program that you do not trust like this. Give it the
[gateway](GATEWAYS.md), or let it be a [plugin](PLUGINS.md), which works in the sandbox.

## Be careful with

- **Never answer by yourself.** A program that says yes to every question has switched your rules off. For a task without a person choose what may be
  done beforehand: a mode, a rule or a [job](CRON.md).
- **Words of a model are foreign words.** They can hold signs that clear a terminal or turn a line round. `shown` in the examples takes them out.
- **An answer that was lost is not a no.** Send the same `command_id` again and you get the first answer.

## Where the code is

`docs/guides/programs/` (the examples), `packages/cli/test/programs-guide.test.ts` (their test), `packages/bff/` (the address),
`packages/protocol/src/client/` and `python/harness_protocol/client/` (the clients).
