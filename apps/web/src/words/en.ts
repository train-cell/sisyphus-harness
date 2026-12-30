/** Every word of the page. Text of a run is never translated. The other languages have to have the same words. */
import type { Run } from "@harness/bff/wire";

export const en = {
  skip: "Go to the content",
  loading: "Loading…",
  signOut: "Sign out",
  toDark: "Dark colors",
  toLight: "Light colors",
  otherLanguage: "Ελληνικά",
  home: "First page",
  copy: "Copy",
  copied: "Copied",
  cannotCopy: "Select the line and copy it",
  again: "Try again",
  reload: "Load again",
  old: { title: "The server does not answer, so this may be old" },
  missing: "This is not there yet",
  partial: "Some of this is missing",
  redacted: "Secrets were taken out of this text.",
  sent: {
    no: "Leave it as it is",
    sending: "Sending…",
    refused: "This was not done",
    uncertain: "No answer came, so nobody knows whether it was done",
    onceMore: "Look at how it stands now. Pressing again does the same thing only once.",
  },
  opensOutside: "opens another site",
  goesTo: (host: string) => `goes to ${host}`,

  signIn: {
    title: "Sign in",
    about:
      "This page belongs to one person on this computer. It opens with a code from the terminal.",
    code: "Code from the terminal",
    hint: (name: string) =>
      `It stands below the address that ${name} has shown. Enter in the terminal shows another one.`,
    windowHint:
      "In this window no code is needed: choose “Sign In Again” in the View menu, or press ⌘R.",
    enter: "Sign in",
    entering: "Signing in…",
    empty: "Type the code first.",
    wrong:
      "This code is not right, or it was used or is too old. Press Enter in the terminal for another one.",
    tooMany: "Too many tries. Press Enter in the terminal for another code.",
  },

  start: {
    all: "All projects",
    may: "What it may do is chosen for each run. Without a choice it asks before each change.",
    now: "What works or waits",
    nothing: "Nothing works now.",
    begun: "begun",
    proof: "The last result and what proves it",
    noProof: "No run has ended yet. Here will stand what it changed and which checks have passed.",
    proven: (passed: number, all: number) =>
      all === 0 ? "No check was asked for" : `${passed} of ${all} checks passed`,
    see: "See the changes and the checks",
    title: "What should be done?",
    where: "Project",
    branch: "branch",
    noBranch: "no branch",
    noProject:
      "This page was not started inside of one project, so no run can begin here. Go into the folder of a project in the terminal and start the page there.",
    noFolder:
      "No folder is chosen yet, so no run can begin here. Choose “Folder for new work…” in the menu bar, behind the sign of this app.",
    goal: "Task",
    goalHint: "Say what should be different afterwards, and how one sees that it is right.",
    noGoal: "Write the task first.",
    mode: "What it may do",
    begin: "Begin",
    beginning: "Beginning…",
    search: "Look for models",
    uncertain: "No answer came. Nobody knows yet whether the run has begun.",
    onceMore: "Press Begin again. The same task does not begin twice by that.",
    openTitle: "Open a run",
    run: "ID of the run",
    runHint: "The terminal shows it when a run begins.",
    open: "Open",
    noRun: "This is no ID of a run.",
    reminders: "Reminders",
    questions: "Waiting for your answer",
    noQuestions: "Nothing waits for an answer.",
    look: "Look at it",
    inTerminal: "Answer in the terminal:",
  },

  modes: {
    ask: ["Ask", "It asks before each change."],
    plan: ["Plan", "It reads and changes nothing."],
    worktree: ["Separate copy", "It works in a branch and a folder of its own."],
    accept_edits: [
      "Edit",
      "It changes files of the project without asking. It still asks before other things.",
    ],
    sandbox_eval: ["Trial", "A trial in a closed place."],
  } as Readonly<Record<Run["contract"]["mode"], readonly [name: string, about: string]>>,

  states: {
    accepted: "Accepted",
    queued: "Waits for its turn",
    running: "Works",
    verifying: "Checks its work",
    waiting_input: "Waits for a message",
    waiting_approval: "Waits for your answer",
    paused: "Paused",
    reconciling: "Not known what became of a change",
    gone: "Its program has ended without a word",
    succeeded: "Done",
    undone: "Not done: a question had no yes",
    failed: "Failed",
    cancelled: "Stopped",
    budget_exhausted: "A limit was reached",
  } as Readonly<Record<string, string>>,
  /** What proves a run that has ended well. */
  proof: {
    passed: "Done, and the checks passed",
    partly: (passed: number, all: number) =>
      passed === 0
        ? all === 1
          ? "Done, but the check did not pass"
          : `Done, but none of the ${all} checks passed`
        : `Done, but only ${passed} of ${all} checks passed`,
    none: "Done. No program has checked it, so look at it yourself",
  },
  reasons: {
    user_cancelled: "a person has stopped it",
    worker_lost: "the program that worked on it is gone",
    crashed: "the program that worked on it is gone",
    effect_unknown: "nobody knows what became of a change",
    time_limit: "the time is over",
    deadline: "the time is over",
    checks_failed: "a check has failed",
    check_failed: "a check has failed",
    check_missing: "a check did not run",
  } as Readonly<Record<string, string>>,

  /** The line in which a person speaks to a run. */
  speak: {
    read: "Read it aloud",
    stop: "Stop the voice",
    waits: "This computer makes the sound.",
    beginning: "Only the beginning is read, because the text is long.",
    failed: {
      ERR_VOICE_OFF:
        "The voice for answers is switched off. You turn it on in the settings, under Voice.",
      ERR_SPEECH_NONE:
        "There is no voice for this text on this computer. The settings say which voices are there.",
      ERR_TOO_MANY: "Another answer is being read. Wait until it ends.",
      otherwise: "The voice does not work now. The answer stays as text.",
    } as Readonly<Record<string, string>> & { readonly otherwise: string },
  },
  say: {
    toRun: "Tell the run something",
    toSession: "Go on in this session",
    steers: "It reads this after the step that it does now. ⌘ or Ctrl with Enter sends it.",
    waits: "Nobody works on this run now. It reads this when it goes on, in the terminal:",
    begins:
      "The run has ended, so a new one begins with this. It knows what was said before. ⌘ or Ctrl with Enter sends it.",
    empty: "Write something first.",
    send: "Send",
    sending: "Sending…",
    steered: "Sent. The run reads it after the step that it does now.",
    kept: "Kept. The run reads it when it goes on.",
    modelAsks: "The model asks you",
    choices: "Choices for the answer",
    ownAnswer: "Or write your own answer below. An answer is words and allows nothing.",
    noAnswer: "No answer",
    noAnswerSaid: "I give no answer to this question. Go on by your own judgement.",
    answered: "Sent. The run goes on with it.",
    unread: "The run had ended before it read this",
    unreadHidden:
      "A secret is hidden in this (***), so no run can begin with it from here. Write it anew without the secret.",
    beginWith: "Begin a new run with it",
    forget: "Leave it",
    reply: "Answer this",
    about: "Your message is about this answer:",
    notAbout: "Not about this",
  },

  pictures: {
    add: "Add a picture",
    hint: "PNG or JPEG, up to 8 MB. You can paste or drop one here too.",
    going: "Pictures that go along",
    one: (nth: number, width: number, height: number) => `Picture ${nth}, ${width} × ${height}`,
    takeOut: (nth: number) => `Take picture ${nth} out`,
    making: "The picture is being made ready…",
    faults: {
      kind: () => "Only a PNG or JPEG picture can go along.",
      large: () => "This picture is larger than 8 MB.",
      many: (most: number) => `${most} pictures go along with one message at most.`,
      unseen: () =>
        "The model gets no pictures, so this one was not added. When it can see, say once in the terminal what a picture costs there at most:",
      unread: () => "This picture cannot be read. It is damaged, or it has too many points.",
      later: () => "Another picture is being made ready. Try again in a moment.",
      failed: () => "The picture did not arrive. Try again.",
    },
  },

  strip: {
    conversation: "Conversation",
    project: "Project",
    branch: "Branch",
    mode: "Mode",
    left: "Left",
    turns: (n: number) => (n === 1 ? "1 turn" : `${n} turns`),
    tokens: (n: string) => `${n} tokens`,
    about: "about",
    noLimit: "no limit",
    files: "Its files",
    beside: "Show it beside others",
    stop: "Stop",
  },
  /** The name that a person gives a conversation. */
  naming: {
    none: "no name",
    /** What is seen, and what is heard behind it. */
    give: ["Give a name", "to the conversation"],
    change: ["Change the name", "of the conversation"],
    title: "The name of this conversation",
    name: "Name of the conversation",
    hint: "At most 60 letters. It helps you to find it again, here and in the terminal. No model reads it.",
    keep: "Keep the name",
    take: "Take the name away",
    empty: "Write a name first.",
    refused:
      "Another conversation has this name, or it would look like an ID (“last”, “session-…”). Choose another one.",
  },
  stop: {
    title: "Stop this run?",
    about:
      "What it has changed so far stays as it is. A command that runs now is ended. The run cannot go on afterwards.",
    yes: "Stop the run",
    no: "Let it work",
    stopping: "Stopping…",
    stale:
      "The run has gone on in the meantime. Look at it again, and stop it if you still want to.",
    over: "The run had ended already.",
    unknown: "No answer came. The page looks at how the run stands.",
  },

  lines: {
    opening: "Connecting…",
    replaying: "Reading what has happened so far…",
    live: "Live",
    reconnecting: "The server does not answer. The page tries again. What you see may be old.",
    full: "Too many windows of this page are open. Close one of them. What you see may be old.",
    kernel_lost: "The kernel does not answer. The server tries again. What you see may be old.",
    ended: "Complete",
    failed: "The page cannot follow this run",
  },
  serverGone: (command: string) =>
    `If you have closed the page in the terminal, start it again: ${command} web`,

  activity: {
    title: "Activity",
    empty: "Nothing has happened yet.",
    earlier: (n: number) => (n === 1 ? "Show 1 earlier entry" : `Show ${n} earlier entries`),
    latest: "Go to the latest",
    fresh: (n: number) => (n === 1 ? "1 new entry" : `${n} new entries`),
    pause: "Stay here",
    follow: "Follow",
    following: "Following what happens",
    staying: "Staying here",
    goal: "Your task",
    message: "Your message",
    says: "The agent",
    nothing: "Nothing works now",
    begins: "Begins",
    thinks: "Waits for the model",
    waits: "Waits for the limit of the provider to end",
    queues: "Waits for its turn at the model",
    writes: "Writes",
    works: "Works",
    checks: "Runs the checks",
    asks: "Waits for your answer",
    calls: "Runs",
    soFar: (count: number) => `${Math.round(count * 10) / 10} so far`,
    showMore: "Show all",
    showLess: "Show less",
  },
  steps: {
    title: "Steps of the task",
    how: (done: string, all: string) => `${done} of ${all} done`,
    about: "The model keeps this list by itself. It is no proof: that is what the checks are for.",
    open: "open",
    now: "works on it",
    done: "done",
    dropped: "left out",
  },
  agents: {
    title: "Agents of this run",
    how: (all: string, atWork: string) =>
      atWork === "0" ? `${all}, none at work` : `${atWork} of ${all} at work`,
    /** The number is the one of `/helpers` in the terminal. */
    name: (at: number) => `Helper ${at}`,
    noPrice: "no price",
    more: (n: string) =>
      `${n} more have worked for it. /helpers in the terminal lists all of them.`,
  },
  call: {
    running: "runs",
    done: "done",
    failed: "failed",
    unknown: "nobody knows how it ended",
    refused: "not begun",
    inside: "from a script",
    output: "Output",
    noOutput: "It said nothing.",
    moreLines: (n: number) => (n === 1 ? "1 more line" : `${n} more lines`),
    cut: (shown: string, total: string) => `Only the first ${shown} of ${total} are shown.`,
  },
  remarks: {
    resumed: "The run goes on from its record.",
    retry: "The answer of the model did not come through, so it is asked again.",
    waits:
      "The limit of the provider is reached. The run waits, and goes on by itself at this time:",
    queues: "Another task asks this model now, so this one waits for its turn.",
    holds_back:
      "Another model is in the memory of the model server. Work in the background puts none out, so this one waits. In memory:",
    puts_out: "The model of this task is not in memory yet. Its server may put out what is there:",
    loaded_unknown:
      "The model server does not say what it has in memory, so nobody knows whether this puts another model out.",
    pictures_left:
      "The request was too large, so pictures have left the conversation, the oldest ones first. So many:",
    other_key: "One of your keys is at a limit of the provider, so another one goes on:",
    no_key: "One of your keys is not there, so another one goes on:",
    attached: "This went to the model along with your words:",
    not_attached: "This did not go along with your words:",
    near_run: "This run has used most of its budget.",
    near_provider: "Most of what you allow this provider for a day is used.",
    near_day: "Most of what you allow for a day is used.",
    near_month: "Most of what you allow for a month is used.",
    refused: "The answer of the model was refused.",
    message_refused: "A check of yours (hook) has refused your message. No model has read it.",
    run_refused: "A check of yours (hook) did not let the run go on.",
    repair: "A check has failed, so the model gets another try.",
    reconciled: "The run has looked at what became of its changes.",
    waiting_input: "The run waits for a message in the terminal.",
    paused: "The run is paused.",
    reconciling: "Nobody knows what became of a change, so the run looks at it first.",
    error: "An error has ended the run.",
    other: "Something that this page does not know.",
  },
  asked: "Asks",
  /** The kernel's sentence about what is asked, in the words of this language. */
  askedAbout: (summary: string) => summary,
  askedHere: "The question stands with the evidence.",
  askedOver:
    "The run is over, and so is this question. Only the terminal of the run could answer it, and without one the answer was no.",
  askedElsewhere:
    "This question lives in the program that works on the run, so only a terminal in which it was started can answer it. Without one the answer was no.",
  gap: {
    expired: "What happened before this place is not kept any more. The result below is complete.",
    overflow: "The page was too slow here, and some entries are missing.",
    again: "Read everything again",
  },

  question: {
    title: "Your answer is needed",
    many: (n: number) =>
      n === 1 ? "1 question waits for your answer" : `${n} questions wait for your answer`,
    kinds: {
      tool_exec: "The run wants to run this command once",
      worktree_merge: "The run wants to bring its changes into the project once",
      external_action: "The run wants to do this outside of the project once",
      screenshot: "The run wants to take a picture of the screen once",
    } as Readonly<Record<string, string>>,
    otherKind: "The run asks for this once",
    commands: (n: number) => `The run wants to run these ${n} commands once each`,
    files: {
      change: (n: number) =>
        n === 1
          ? "The run wants to change this file once"
          : `The run wants to change these ${n} files once`,
      read: "The run wants to read this once",
      name: "Files",
      linesOf: (name: string) => `Lines of ${name}`,
      loading: "Reading the lines of the change…",
      failed: "The lines cannot be read now, so nobody can say yes here",
      why: {
        too_large:
          "It is too large to be shown here. The yes is for exactly this content all the same.",
        private: "It may hold keys, so its lines are not shown.",
      } as Readonly<Record<"too_large" | "private", string>>,
      missing: (n: number) =>
        n === 1 ? "1 more line is not shown here" : `${n} more lines are not shown here`,
      partial: (n: number) =>
        n === 1
          ? "1 line is not whole: a key is covered in it, or it is too long"
          : `${n} lines are not whole: a key is covered in them, or they are too long`,
    },
    command: "Command",
    nameOf: (name: string, at: number, of: number) => `${name} ${at} of ${of}`,
    where: "Folder",
    may: "It gets",
    network: "Network",
    noNetwork: {
      none: "None, also after a yes. In your own terminal nothing holds the command back, so read it first.",
      no_server:
        "None, also after a yes: a server on the internet cannot be reached. In your own terminal nothing holds the command back, so read it first.",
      code: "None, also after a yes.",
    },
    with: "It can also use",
    longest: "Longest time",
    changes: "It may change",
    wholeProject: "every file of the project",
    nothing: "nothing",
    evidence: "How things stand",
    noChecks: (wanted: number) =>
      wanted === 0
        ? "No check was asked for"
        : wanted === 1
          ? "The check has not run yet"
          : `None of the ${wanted} checks has run yet`,
    checksBad: (n: number) =>
      n === 1 ? "1 check failed or did not run" : `${n} checks failed or did not run`,
    checksGood: (n: number) => (n === 1 ? "The last check passed" : `The last ${n} checks passed`),
    filesSoFar: (n: number) =>
      n === 1 ? "1 file is different now" : `${n} files are different now`,
    seeChanges: "See the changes",
    expires: "Holds until",
    remaining: (time: string) => `${time} left`,
    code: "Code",
    codeHint: "The terminal shows the same one.",
    exact: "Everything that the yes covers",
    allow: "Allow once",
    allowAll: (n: number) => `Allow these ${n} once`,
    denyAll: "Allow none of them",
    deny: "Do not allow",
    always: (kind: string) => `Always for ${kind}…`,
    allowAlways: "Allow from now on",
    notAlways: "Back, only this once",
    allowing: "Allowing…",
    denying: "Refusing…",
    soon: "This is new. The yes works in a moment, so that you can read it first.",
    tooEarly: "That press came too early and did not count. Read the question and press again.",
    onlyThis: "The yes is for exactly this, once. It does not allow a merge or anything after it.",
    onlyThese: (n: number) =>
      `The yes is for exactly these ${n}, once each. When one of them changes what another is about, that one is asked again. A no is for all of them.`,
    hidden:
      "This command has signs that one cannot see, or that only look like a space. They are written out here as ⟨U+…⟩.",
    allowed: "Allowed once.",
    forGood: "Allowed from now on. The rule stands in the settings, under Rules and folders.",
    denied: "Not allowed. The run is told so.",
    expired:
      "The question was too old, so nothing was done. The run asks again if it still needs it.",
    elsewhere: (status: string, surface: string) => `Already answered ${surface}: ${status}.`,
    gone: "The question does not wait any more, and nothing was done with your answer.",
    stale: "The question has changed. This is how it is now. Look at it again.",
    uncertain:
      "No answer came from the server, so nobody knows yet whether your answer has arrived.",
    checkNow: "Look at how it stands",
    notYet: "Your answer has not arrived. The question still waits.",
    failed: "Your answer was refused",
    tampered: (n: number) =>
      n === 1
        ? "A question was changed after it was asked. It cannot be answered."
        : `${n} questions were changed after they were asked. They cannot be answered.`,
    tamperedHere:
      "A question was changed after it was asked. It cannot be answered here, and it may be one of this run.",
    tamperedNext: "Look for the reason in the terminal:",
    fault: "The questions cannot be read now",
  },
  folder: {
    yes: "Let it start these",
    no: "Keep them off",
    said: {
      yes: "You have said yes to exactly these. From the next task on its tests run by themselves.",
      no: "You have said no to them. Tasks work without them.",
    },
  },
  statuses: {
    pending: "waiting",
    approved: "allowed",
    denied: "not allowed",
    expired: "too old",
  } as Readonly<Record<string, string>>,
  surfaces: { tui: "in the terminal", studio: "in the browser" } as Readonly<
    Record<string, string>
  >,
  elsewhere: "somewhere else",
  scopes: {
    process_exec: "to run a program in the sandbox",
    fs_read: "to read files",
    fs_write: "to change files",
    network: "to use the network",
  } as Readonly<Record<string, string>>,

  changes: {
    title: "Changes",
    none: "No file is different.",
    since: (commit: string) =>
      `Compared with commit ${commit}, without what earlier tasks of the conversation left there`,
    sinceNothing: "Compared with the beginning of the run",
    files: (n: number) => (n === 1 ? "1 file" : `${n} files`),
    how: { new: "new", changed: "changed", deleted: "deleted" } as Readonly<
      Record<"new" | "changed" | "deleted", string>
    >,
    byRun: "The run wrote it",
    notByRun: "By a command, by somebody else, or from before",
    updating: "The files have changed. The page reads them again…",
    left: "equal lines are left out",
    more: (n: number) => (n === 1 ? "Show 1 more line" : `Show ${n} more lines`),
    line: "Line",
    split: "Old and new beside each other",
    before: "Before",
    now: "Now",
    added: "added",
    removed: "removed",
    failed: "The changes cannot be read",
    byWeight: "First what others use",
    ordering: "Looks which files use the changed ones. The first time it can take half a minute…",
    ordered:
      "First the files that others use, the most used first. Last what a program has written.",
    notAllOrdered: "Nobody could say of all files who uses them",
    noOrder: "The order cannot be worked out",
    usedBy: ({ place, users }: { place: "used" | "alone" | "made"; users: number | null }) =>
      place === "made"
        ? "a program makes it"
        : users === null
          ? "nobody has said who uses it"
          : users === 0
            ? "used by no other file that the index knows"
            : users === 1
              ? "used by 1 other file"
              : `used by ${users} other files`,
  },
  made: {
    title: "Files that the run wrote",
    failed: "The files that the run wrote cannot be read",
    how: { made: "new", changed: "changed" } as Readonly<Record<"made" | "changed", string>>,
    gone: "not there any more",
    hidden: "its name says that it holds secrets, so the page does not open it",
    more: (n: number) => (n === 1 ? "and 1 more file" : `and ${n} more files`),
  },
  checks: {
    title: "Checks",
    about: "The harness runs them itself. What the model says about its work does not count here.",
    passed: "passed",
    failed: "failed",
    skipped: "skipped",
    missing: "did not run",
    yours: "Whether it is right, only you can say",
    notYet: "has not run yet",
    optional: "not required",
    evidence: "What it said",
    receipt: "Receipt",
    noReceipt: "The receipt comes when the run has ended.",
    unknownEffects: "Nobody knows what became of these changes",
    took: "Time",
    used: "Used",
    unknownTokens: "tokens unknown",
    readWritten: (read: string, written: string) => `${read} tokens read, ${written} written`,
    free: "a model on this computer, no price",
    unknownCost: "cost unknown",
    approvals: (n: number) =>
      n === 1 ? "1 answer of yours was used" : `${n} answers of yours were used`,
    corrections: "What you said while it worked",
    wayBack: "To take back what it changed, in the terminal:",
    folder: (command: string) =>
      `Your yes to what this folder starts is missing, or it starts something else since then. You say it below, or with ${command} in a terminal.`,
    folderNo: "You have said no to what this folder starts.",
    exit: (code: string) => `exit code ${code}`,
    ends: {
      signal: "ended by a signal",
      deadline: "ended because it took too long",
      "output limit": "ended because it wrote too much",
      stopped: "stopped",
    } as Readonly<Record<string, string>>,
    after: (time: string) => `after ${time}`,
    /** The sentences of the harness itself, in the language of the page. */
    sayings: {} as Readonly<Record<string, string>>,
  },
  details: {
    title: "Details",
    task: "Task",
    may: "What it may do",
    scope: "It may change",
    tools: "Tools",
    models: "Where the models run",
    local: "only on this computer",
    limits: "Limits",
    commit: "Commit",
    run: "Run",
    begun: "Begun",
    terminal: "In the terminal",
    effects: "What it did outside of its own record",
    noEffects: "Nothing yet.",
    answers: "Your answers",
    noAnswers: "None yet.",
    effect: {
      prepared: "prepared",
      dispatched: "on its way",
      confirmed: "done",
      unknown: "not known",
      reconciled: "looked at afterwards",
    } as Readonly<Record<string, string>>,
  },
  next: {
    title: "What you can do now",
    waiting_input: "Answer in the terminal:",
    paused: "Go on in the terminal:",
    reconciling: "Go on in the terminal:",
    gone: "What it has done is still there. Another program can go on with it, in the terminal:",
    succeeded:
      "Look at the changes. They are in the folder of the project and in no commit, so you decide what becomes of them. In the terminal:",
    succeededApart:
      "Look at the changes. They are in the copy of this run, beside the project, and in no commit, so you decide what becomes of them. In the terminal:",
    ended: "Look at what the checks said. To see the whole course in the terminal:",
  },

  wrong: {
    title: "This does not work now",
    code: "Code",
    codes: {
      ERR_NOT_FOUND: "This is not here, or this page may not see it.",
      ERR_UNAVAILABLE: "This is not available here.",
      ERR_EXISTS: "This name is taken already. Nothing was changed.",
      ERR_NO_MODEL: "You have not chosen a model yet, and no task begins without one.",
      ERR_FILE_CLOSED:
        "A file of the app folder is closed for the program. `doctor` says which one, and how to open it.",
      ERR_UNREACHABLE: "The server does not answer.",
      ERR_STALE_BASE: "Things have changed in the meantime. Look at them again.",
      ERR_ABILITY_LEVEL:
        'A model that wrote this change may not do that now. Its level is under "Safety and limits".',
      ERR_CHANGE_BRAKE:
        'Too many changes have failed one after the other. None goes on until you let it, under "Safety and limits".',
      ERR_EVOLUTION_OFF: "The kill switch has stopped changes. Nothing was changed.",
      ERR_GROWTH_OFF: "The kill switch has stopped new parts. Nothing was changed.",
      ERR_RING0_UNSEALED: "Ring 0 is not sealed, so the kernel refuses this.",
      ERR_INVALID_TRANSITION: "The change has moved on in the meantime. Look at it again.",
      ERR_CANDIDATE_OPEN: "Another change of the same part is still open. That one comes first.",
      ERR_LEARN_DRIFT:
        "The files of this change are not the ones that the kernel has written down, so the page does not show them.",
      ERR_HUMAN_DRIFT_DETECTED: "A file was edited by hand. It stays as it is.",
      ERR_RECONCILE_REQUIRED:
        "An earlier step was cut off and is not at its end. Try again in a moment.",
      ERR_SWITCH_UNDER_WAY: "The files are switched right now. Try again in a moment.",
      ERR_CONNECTION_LOST: "The kernel does not answer.",
      ERR_KERNEL_NOT_RUNNING: "The kernel does not run.",
      ERR_TOO_MANY: "Too many at once. Try again in a moment.",
      ERR_HAS_SECRET:
        "A secret is hidden in what you have seen (***), and saving this would put the stars in its place. Change it at your computer, or write that part anew.",
      ERR_NO_OPEN_RUN:
        "The run had ended before it could read this. Send it again to begin a new one.",
      ERR_PATH_HIDDEN: "It holds secrets, or belongs to git, so the page does not show it.",
      ERR_PICTURE_GONE: "A picture is not kept any more. Take it out, and put it in again.",
      ERR_RUN_OPEN: "A run of this conversation has not ended, so no other one begins.",
      ERR_NO_PICTURE:
        "This is no picture that the page can show. It shows PNG, JPEG, GIF and WebP.",
      ERR_FILE_TOO_LARGE: "The file is too large for the page. Open it at your computer.",
      ERR_FILE_BINARY: "The file is no text, so the page does not show it.",
      ERR_PATH_CHANGED: "The file changed while the page read it. Try again.",
      ERR_FILE_UNREADABLE: "The file cannot be read. Its rights may forbid it.",
      ERR_PATH_KIND: "This is no plain file, or no folder any more.",
      ERR_PATH_OUTSIDE: "This lies outside of the project, so the page does not show it.",
      ERR_PROJECT_MISSING: "The folder of the project is not there.",
      ERR_FOLDER_GONE: "The folder in which this run has worked is gone.",
      ERR_IN_USE:
        "A run of this project is still open and may change its files. Try again when it has ended.",
    } as Readonly<Record<string, string>>,
    page: "The page has made a mistake. Load it again. The run is not touched by this.",
  },
  tell: {
    question: (summary: string) => `Your answer is needed: ${summary}`,
    ended: (state: string) => `The run has ended: ${state}`,
    check: (name: string, outcome: string) => `Check ${name}: ${outcome}`,
  },
  tab: { asks: "Answer needed", ended: "Ended" },
};

export type Words = typeof en;
