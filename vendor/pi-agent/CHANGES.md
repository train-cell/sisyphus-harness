# Changes to the vendored loop of Pi

Origin: https://github.com/earendil-works/pi, `packages/agent`, commit `12bc72fe59d0c859a9e7f90e0827c92397582ec8` (version 1.11.0), MIT.
Files taken: `src/agent-loop.ts`, `src/types.ts`, `src/stream-fn.ts`. `src/index.ts` and `package.json` name only these parts. The rest of the package (the `Agent`
class, the proxy) is not used. Each change is marked in the code with its number.

| Change | Where | What | Why |
|---|---|---|---|
| changed(1) | `types.ts` | `AgentToolParams` gives an object of any members. The type `Static` of `@earendil-works/pi-schema` is gone | The package would be one more dependency for one type. Our tools check their arguments at run time against the JSON schema |
| changed(2) | `agent-loop.ts`, 8 comments | `@ts-expect-error` before lines that our compiler settings refuse (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`) | The code runs as before, and the other lines stay checked |
| changed(3) | `agent-loop.ts`, `types.ts` | The hook `refuseToolCalls`: the app refuses all tool calls of one response, with a text for each | Our strict checks refuse a batch as a whole (plan 7.1). The way was there already for a response that was cut by the length limit; the hook opens it for the other reasons |

## Tests

`test/agent-loop.test.ts` is the upstream test file of the loop. changed(4): it takes the schema builders from
`packages/runtime/test/pi-agent/schema-builders.ts` and has no type check. `packages/runtime/test/pi-agent/upstream.test.ts` runs it in our test suite. The tests of the hook are in
`packages/runtime/test/pi-agent/refuse.test.ts`.
Not taken: `agent-tool-typebox.test.ts` (it tests the type that change 1 removes), `agent.test.ts`, `proxy.test.ts` and `e2e.test.ts` (they test
parts that are not vendored).

## Taking a newer version

Copy the three files from the new commit, apply the changes above again, run the tests, and write the new commit into the headers, into
this file and into `reuse/MANIFEST.toml`.
