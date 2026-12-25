"""Private families: TypeScript functions that run other functions."""

from __future__ import annotations

from harness_eval.drafts import Draft
from kit import Draw, Later, code_task, shown

# ---------- steps that lie around each other ----------

CHAIN_BEFORE = """// Τα steps που περνά κάθε request για %feature%.
export type Request = { path: string; notes: string[] };
export type Handler = (request: Request) => Promise<string>;
export type Step = (request: Request, next: Handler) => Promise<string>;

export function %name%(steps: Step[], last: Handler): Handler {
  return async (request) => {
    for (const step of steps) await step(request, last);
    return last(request);
  };
}
"""
CHAIN_AFTER = """// Τα steps που περνά κάθε request για %feature%.
export type Request = { path: string; notes: string[] };
export type Handler = (request: Request) => Promise<string>;
export type Step = (request: Request, next: Handler) => Promise<string>;

export function %name%(steps: Step[], last: Handler): Handler {
  let handler = last;
  for (const step of [...steps].reverse()) {
    const next = handler;
    handler = async (request) => step(request, next);
  }
  return handler;
}
"""
CHAIN_CASES = """
function named(name: string): Step {
  return async (request, next) => {
    request.notes.push(`${name} in`);
    const answer = await next(request);
    request.notes.push(`${name} out`);
    return `${name}(${answer})`;
  };
}

const closed: Step = async (request) => {
  request.notes.push("closed");
  return "no";
};

const moved: Step = (request, next) => next({ ...request, path: `${request.path}/moved` });

const saved: Step = async (request, next) => {
  try {
    return await next(request);
  } catch (error) {
    return `saved: ${(error as Error).message}`;
  }
};

const last: Handler = async (request) => {
  request.notes.push("last");
  if (request.path === "/%broken%") throw new Error("%broken%");
  return request.path;
};

async function sent(steps: Step[], path: string, times = 1): Promise<unknown[]> {
  const before = [...steps];
  const handler = %name%(steps, last);
  const notes: string[] = [];
  const answers = [];
  for (let time = 0; time < times; time += 1) {
    answers.push(await handler({ path, notes }).catch((error: Error) => `error ${error.message}`));
  }
  return [answers, notes, steps.every((step, place) => step === before[place])];
}
"""


def steps_around(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "steps-around-each-other-mixed")
    a, b, c, path, broken = (draw.word(label, 5) for label in ("a", "b", "c", "path", "broken"))
    three = [f"{a} in", f"{b} in", f"{c} in", "last", f"{c} out", f"{b} out", f"{a} out"]
    whole = f"{a}({b}({c}(/{path})))"
    calls: dict[str, tuple[str, list[object]]] = {
        "three steps": (
            f'[named("{a}"), named("{b}"), named("{c}")], "/{path}"',
            [[whole], three, True],
        ),
        "three steps, two requests": (
            f'[named("{a}"), named("{b}"), named("{c}")], "/{path}", 2',
            [[whole, whole], three * 2, True],
        ),
        "a step that does not go on": (
            f'[named("{a}"), closed, named("{b}")], "/{path}"',
            [[f"{a}(no)"], [f"{a} in", "closed", f"{a} out"], True],
        ),
        "a step that changes the request": (
            f'[moved, named("{a}"), moved], "/{path}"',
            [[f"{a}(/{path}/moved/moved)"], [f"{a} in", "last", f"{a} out"], True],
        ),
        "a step that catches an error": (
            f'[named("{a}"), saved, named("{b}")], "/{broken}"',
            [[f"{a}(saved: {broken})"], [f"{a} in", f"{b} in", "last", f"{a} out"], True],
        ),
        "an error that nobody catches": (
            f'[named("{a}")], "/{broken}"',
            [[f"error {broken}"], [f"{a} in", "last"], True],
        ),
        "no steps": (f'[], "/{path}"', [[f"/{path}"], ["last"], True]),
    }
    return code_task(
        draw,
        lang="typescript",
        said="mixed",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("chain", "compose", "wrapped")),
            "feature": draw.word("feature"),
            "broken": broken,
        },
        prompt="""Η `%name%(steps, last)` στο `src/chain.ts` φτιάχνει έναν handler από πολλά steps.
Τώρα τρέχει το ένα step μετά το άλλο. Άλλαξέ την ώστε το ένα step να είναι γύρω από το επόμενο: το
πρώτο step παίρνει ως `next` έναν handler που τρέχει το δεύτερο, και ούτω καθεξής, και το `next` του
τελευταίου step είναι το `last`. Έτσι κάθε step μπορεί να κάνει κάτι πριν και μετά το `next`, να
δώσει άλλο request ή να μην καλέσει καθόλου το `next`, και τότε τα υπόλοιπα δεν τρέχουν. Ο handler
επιστρέφει ό,τι επιστρέφει το πρώτο step, ή το `last` όταν δεν υπάρχουν steps, και τα errors
περνούν από μέσα προς τα έξω. Ο ίδιος handler δουλεύει για πολλά requests, και το array `steps` δεν
αλλάζει. Άλλαξε μόνο το `src/chain.ts`.""",
        start={"src/chain.ts": CHAIN_BEFORE},
        good={"src/chain.ts": CHAIN_AFTER},
        imports='import { %name%, type Handler, type Step } from "./src/chain.ts";',
        seen=("no steps", 'await %name%([], async () => "a")({ path: "", notes: [] })', '"a"'),
        helpers=CHAIN_CASES,
        calls={name: (f"sent({given})", Later(right)) for name, (given, right) in calls.items()},
        wrongs={
            "inside-out": (
                "puts the last step outside",
                "[...steps].reverse()",
                "steps",
            ),
            "turns-the-steps": (
                "turns the array of the caller around",
                "[...steps].reverse()",
                "steps.reverse()",
            ),
            "first-step-only": (
                "leaves out what lies between the first step and the last handler",
                "    const next = handler;\n",
                "    const next = last;\n",
            ),
            "goes-on-anyway": (
                "calls the last handler also when a step does not go on",
                "    handler = async (request) => step(request, next);\n",
                "    handler = async (request) => {\n"
                "      const answer = await step(request, next);\n"
                '      if (request.notes.at(-1) === "closed") await last(request);\n'
                "      return answer;\n    };\n",
            ),
            "request-stays": (
                "gives every step the request of the beginning",
                "    handler = async (request) => step(request, next);\n",
                "    handler = async (request) => step(request, () => next(request));\n",
            ),
            "answer-of-the-last": (
                "returns what the last handler returns",
                "    handler = async (request) => step(request, next);\n",
                '    handler = async (request) => {\n      let inner = "";\n'
                "      const answer = await step(request, async (given) => {\n"
                "        inner = await next(given);\n        return inner;\n      });\n"
                "      return inner || answer;\n    };\n",
            ),
            "works-once": (
                "works for the first request only",
                "  return handler;\n",
                "  let used = false;\n  return async (request) => {\n"
                "    if (used) return last(request);\n    used = true;\n"
                "    return handler(request);\n  };\n",
            ),
        },
    )


# ---------- not more than so many at the same time ----------

LIMIT_BEFORE = """// Φέρνει πολλά αρχεία για %feature%.
export async function %name%<In, Out>(
  items: In[],
  most: number,
  work: (item: In) => Promise<Out>,
): Promise<Out[]> {
  return Promise.all(items.map((item) => work(item)));
}
"""
LIMIT_AFTER = """// Φέρνει πολλά αρχεία για %feature%.
export async function %name%<In, Out>(
  items: In[],
  most: number,
  work: (item: In) => Promise<Out>,
): Promise<Out[]> {
  const results: Out[] = [];
  const left = items.entries();
  async function worker(): Promise<void> {
    for (const [place, item] of left) results[place] = await work(item);
  }
  await Promise.all(Array.from({ length: most }, worker));
  return results;
}
"""
LIMIT_CASES = """
/** Each item runs until it is let go, in this order. */
async function watched(items: string[], most: number, order: string[]): Promise<unknown[]> {
  const running = new Map<string, () => void>();
  const seen: string[][] = [];
  const pause = () => new Promise((done) => setImmediate(done));
  const all = %name%(items, most, (item) => {
    return new Promise<string>((done) => running.set(item, () => done(`${item}!`)));
  });
  await pause();
  for (const item of order) {
    seen.push([...running.keys()]);
    running.get(item)?.();
    running.delete(item);
    await pause();
  }
  return [await all, seen];
}

async function broken(items: string[], most: number, bad: string): Promise<unknown> {
  const work = async (item: string) => {
    if (item === bad) throw new Error(`no ${item}`);
    return item;
  };
  return %name%(items, most, work).catch((error: Error) => error.message);
}
"""


def few_at_a_time(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "few-at-the-same-time-mixed")
    names = [draw.word(f"name{place}", 3 + place) for place in range(5)]
    a, b, c, d, e = names

    def right(items: list[str], most: int, order: list[str]) -> list[object]:
        left, running, seen = [*items], [], []
        while len(running) < most and left:
            running.append(left.pop(0))
        for item in order:
            seen.append([*running])
            running.remove(item)
            running += left[:1]
            left = left[1:]
        return [[f"{item}!" for item in items], seen]

    runs = {
        "five items, two at a time": (names, 2, [a, b, c, d, e]),
        "five items, the first takes longest": (names, 2, [b, c, d, e, a]),
        "five items, three at a time": (names, 3, [c, a, b, e, d]),
        "four items, one at a time": ([d, a, c, b], 1, [d, a, c, b]),
        "two items, four at a time": ([b, a], 4, [a, b]),
        "as many as there are": ([a, b, c], 3, [c, b, a]),
        "nothing to do": ([], 2, []),
    }
    return code_task(
        draw,
        lang="typescript",
        said="mixed",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("mapLimited", "fewAtATime", "eachLimited")),
            "feature": draw.word("feature"),
        },
        prompt="""Η `%name%(items, most, work)` στο `src/limit.ts` ξεκινά τώρα όλα τα items μαζί.
Άλλαξέ την ώστε να τρέχουν το πολύ `most` την ίδια στιγμή. Τα items ξεκινούν με τη σειρά τους, και
μόλις τελειώσει ένα ξεκινά το επόμενο, χωρίς να περιμένει τα άλλα που τρέχουν. Το αποτέλεσμα είναι
ένα array με τη σειρά των items και όχι με τη σειρά που τελείωσαν. Αν το `work` αποτύχει για ένα
item, ο caller παίρνει το ίδιο error. Το `most` είναι τουλάχιστον 1 και μπορεί να είναι μεγαλύτερο
από το πλήθος των items. Άλλαξε μόνο το `src/limit.ts`, χωρίς νέα packages.""",
        start={"src/limit.ts": LIMIT_BEFORE},
        good={"src/limit.ts": LIMIT_AFTER},
        imports='import { %name% } from "./src/limit.ts";',
        seen=("one item", "await %name%([1], 1, async (item) => item + 1)", "[2]"),
        helpers=LIMIT_CASES,
        calls={
            **{
                name: (
                    f"watched({shown(items)}, {most}, {shown(order)})",
                    Later(right(items, most, order)),
                )
                for name, (items, most, order) in runs.items()
            },
            "the second one fails": (f"broken({shown(names)}, 2, {shown(b)})", Later(f"no {b}")),
            "the last one fails": (f"broken({shown(names)}, 2, {shown(e)})", Later(f"no {e}")),
        },
        wrongs={
            "in-groups": (
                "waits for a whole group before the next one begins",
                "  await Promise.all(Array.from({ length: most }, worker));\n",
                "  for (let from = 0; from < items.length; from += most) {\n"
                "    const group = items.slice(from, from + most);\n"
                "    results.push(...(await Promise.all(group.map((item) => work(item)))));\n  }\n"
                "  if (items.length < 0) await worker();\n",
            ),
            "in-the-order-of-the-end": (
                "gives the results in the order in which they came",
                "results[place] = await work(item)",
                "results.push(await work(item))",
            ),
            "one-too-many": (
                "lets one more run",
                "{ length: most }",
                "{ length: most + 1 }",
            ),
            "always-one": (
                "does one after the other",
                "{ length: most }",
                "{ length: 1 }",
            ),
            "last-first": (
                "begins with the last item",
                "  const left = items.entries();\n",
                "  const left = [...items.entries()].reverse().values();\n",
            ),
            "error-is-lost": (
                "leaves a hole where an item failed",
                "    for (const [place, item] of left) results[place] = await work(item);\n",
                "    for (const [place, item] of left) {\n"
                "      const [done] = await Promise.allSettled([work(item)]);\n"
                '      if (done.status === "fulfilled") results[place] = done.value;\n    }\n',
            ),
            "waits-for-none": (
                "returns before the last ones are done",
                "  await Promise.all(Array",
                "  await Promise.race(Array",
            ),
        },
    )
