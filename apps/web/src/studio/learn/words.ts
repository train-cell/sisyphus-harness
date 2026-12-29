/**
 * The words of the pages of "Learn", a block for each page. What a change is called, its states, its checks and its reasons are not here:
 * they come from the terminal (`change-words.ts`), so nothing has two names.
 */
import { wordsOf } from "../../words/index.ts";
import { whyInGreek } from "./report-why.ts";

export const useLearnWords = wordsOf(
  {
    /** The head that the pages share (`head.tsx`). */
    ways: "Pages about learning",
    notBuilt: {
      title: "This page is not built yet",
      nowhere: "Nothing in the terminal shows this today either.",
      inTerminal: "Until then the terminal shows it:",
    },

    /** A change in one line (`change-line.tsx`). */
    line: {
      size: (files: number, added: string, removed: string) =>
        `${files === 1 ? "1 file" : `${files} files`}, lines: +${added} −${removed}`,
      noSize: "size not known",
      by: (who: string) => `written by ${who}`,
      byLesson: "from a correction of yours",
      byNobody: "no model wrote it",
      noTime: "nobody can read any more when it was made",
    },
    list: {
      more: "Show older ones",
      damaged: "The record of this one is damaged. It goes no further.",
    },

    /** The lines of files (`lines.tsx`). */
    lines: {
      none: "No file is different.",
      of: (path: string) => `Lines of ${path}`,
      what: "What happens to the line",
      text: "The line",
      signs: { "+": "comes", "-": "goes", " ": "stays", "~": "lines left out" } as Readonly<
        Record<"+" | "-" | " " | "~", string>
      >,
      /** Why a file has no lines, by the sentence of the program that has compared it (`packages/cli/src/tui/changes.ts`, `history/edits.ts`). */
      whys: {
        "it is no text": "It is no text.",
        "it is empty": "It is empty.",
        "only its rights are others": "Only its rights are different.",
        "too large to be shown": "It is too large to be shown.",
        "this is no file, and it is not followed": "This is no file, and it is not followed.",
      } as Readonly<Record<string, string>>,
      missing: (count: number) =>
        count === 1 ? "1 more line is not shown here." : `${count} more lines are not shown here.`,
    },

    /** What a change costs and saves (`measures.tsx`). */
    measures: {
      caption: "What it has cost and what it saves",
      tokens: "Tokens",
      money: "Money",
      minutes: "Minutes",
      spent: "Trying it out has cost",
      promised: "Promised for 30 days",
      saved: "Saved so far",
      notMeasured: "Not measured",
      notProven: "nothing certain yet",
    },

    /** The button that takes a change back, and its window (`take-back.tsx`). */
    back: {
      take: "Take back",
      title: "Take this change back?",
      yes: "Yes, take it back",
      done: "Taken back.",
      notYet: (state: string) => `The way back has begun and is not over. State now: ${state}`,
      notInUse: "It is not in use yet, so nothing has to be put back. It ends here.",
      comesBack: "The version from before it comes back.",
      goesAway: "The part was not there before, so it goes away.",
      core: "You have merged this change into the program yourself. Take it out of the code first, with git revert. Then this button writes down that it is gone.",
      edited: "Somebody has edited these files by hand",
      editedAbout:
        "Red lines are what the harness wrote, green lines are what stands there now. Nothing is written over unless you choose it here.",
      deleted: "The files of this part were deleted by hand.",
      letThemGo: "Put my edits aside in a copy, and take the change back",
      moved: "Nothing was changed: something has moved on since you looked",
      movedAbout: "Above stands how it is now. Look at it, and choose again.",
    },

    /** The checks of the gate and the critic (`evidence.tsx`). */
    checks: {
      caption: "The checks of the gate",
      states: { passed: "passed", failed: "failed", open: "not decided", not_needed: "not needed" },
      notEnough: (there: string, needed: string, unit: string) =>
        `Not enough evidence yet: ${there} of about ${needed} ${unit}.`,
      units: {
        pairs: "pairs (a pair is one task, done with it and without it)",
        families: "groups of tasks",
        repetitions: "repetitions of each task",
        examples: "examples",
      },
      tasks: (points: string, side: number) =>
        side === 0
          ? "as many tasks are solved as before"
          : `of 100 tasks ${points} ${side > 0 ? "more" : "fewer"} ${points === "1" ? "is" : "are"} solved`,
      needs: (share: string, side: number) =>
        side === 0
          ? "a solved task needs as many tokens as before"
          : `a solved task needs ${share} ${side > 0 ? "more" : "fewer"} tokens`,
      seen: (said: string) => `Seen: ${said}.`,
      limit: (said: string) => `Still allowed: ${said}.`,
      works: (count: number) =>
        count === 0
          ? "none of its examples works"
          : count === 1
            ? "1 of its examples works"
            : `${count} of its examples work`,
      luck: (share: string) => `Luck alone gives such a result in ${share} of all cases.`,
      level: (value: number, needed: number | null) =>
        needed === null
          ? `The model has level ${value}.`
          : `The model has level ${value}, and level ${needed} is needed.`,
      count: (value: string) => `Counted: ${value}.`,
      countOf: (value: string, needed: string) => `Counted: ${value}. The limit is ${needed}.`,
      noCritic: "No critic was asked about this change.",
      critic: {
        passed: "The critic has found nothing against it. It wrote:",
        failed: "The critic is against it. It wrote:",
        open: "The critic has given no answer that counts. The gate says:",
      },
    },

    /** The drawing with its table (`before-after.tsx`). */
    compare: {
      before: "Without the change",
      after: "With the change",
      none: "Not measured",
      recording: (name: string) => `${name} (recording)`,
      recordingMeans:
        "A recording answered here in place of the model. Such numbers show that the test works, and nothing about the model.",
      caption: (name: string) => `Solved tasks with the change and without it: ${name}`,
      version: "Version",
      solved: "Solved",
      tried: "Tries",
      share: "Share",
      likely: "Likely between",
      between: (low: string, high: string) => `${low} and ${high}`,
    },

    /** /learn */
    changes: {
      about: "What the harness changed in itself, the newest first. Each change can be taken back.",
      measures: "Tokens, money and minutes stand side by side. They are never added up.",
      others: "What was refused or still waits has changed nothing, so it is not here:",
      toRefused: "Refused",
      toApprove: "To approve",
      promised: "Promised",
      nothingPromised: "No number was promised.",
      came: "What came",
      notYet: "Not measured yet",
      repaired: (count: number, all: number) =>
        all === 1
          ? count === 1
            ? "the example it was made for works now"
            : "not proven that the example it was made for works now"
          : `${count} of ${all} examples it was made for work now`,
      worse: (count: number) =>
        count === 0
          ? "nothing was seen that got worse"
          : count === 1
            ? "1 check found something worse"
            : `${count} checks found something worse`,
      cost: (share: string, side: number) =>
        side === 0
          ? "a task costs the same"
          : `a task costs ${share} ${side > 0 ? "more" : "less"}`,
      time: (share: string, side: number) =>
        side === 0
          ? "a task takes as long as before"
          : `a task takes ${share} ${side > 0 ? "longer" : "less time"}`,
      fromTrial: "Measured in the trial before it came into use.",
      fromTalks: (count: number) => `Measured in ${count} of your conversations.`,
    },

    /** /learn/approve */
    approve: {
      about:
        "Changes of the harness in itself that need your yes. What your yes means stands before the button. Nothing here is in use yet.",
      none: "Nothing waits for you",
      noneAbout: "A change that needs your yes stands here with all that you need to decide.",
      list: "These wait for you",
      more: (count: number) => `Only the newest ${count} stand here.`,
      rights: "What it may touch",
      rings: {
        ring_2a: "Words and settings that the harness reads.",
        ring_2b: "A part that runs as a program, for example a plugin.",
        ring_1: "The code of the harness itself.",
      } as Readonly<Record<string, string>>,
      noNewRights: "It asks for no new right.",
      rightsOpen: "Nobody has checked yet whether it asks for new rights.",
      cost: "Trying it has cost",
      three: (tokens: string, money: string, minutes: string) =>
        `Tokens: ${tokens}. Money: ${money}. Minutes: ${minutes}.`,
      ends: "Runs out",
      endsNever:
        "It has no end date. It ends by itself when another version of the same part comes into use first.",
      folder: "Folder",
      nothingMerged:
        "Your yes merges nothing. You put the change into the program yourself, from this folder of the harness:",
      tests: "The tests",
      critic: "The critic",
      lines: "What it changes, line by line",
      lessonLines: "This counts with your yes, letter by letter",
      yesVersion: "Yes to this version",
      askVersion: "Say yes to this version of the program?",
      yesLesson: "Yes, use it",
      yesTry: "Yes, try it",
      askTry: "Try this from now on?",
      thisVersion: "Your yes counts for exactly these lines. Another version needs another yes.",
      notAllHere:
        "Not all of it stands on this page. Your yes counts for the whole version. It lies in this folder of the harness:",
      no: "No, refuse it",
      noAbout: "It ends here, and nothing of it comes into use.",
      whyNo: "Why (you may leave this empty)",
      onlyNo: "Its record is damaged, so it takes no yes. You can refuse it.",
      noLines: "Its lines cannot be read now, so nobody can say yes to them.",
      notAllLines:
        "Not all of its lines can be shown, so it takes no yes. Refuse it, and teach it in fewer words.",
      accepted: "The kernel has written down your yes.",
      refused: "Refused. Nothing of it is in use.",
      notCounted: "Your answer did not count",
      movedSince: "It has moved on since your yes",
      standsNow: (state: string) => `The change stands now: ${state}.`,
    },

    /** /learn/change */
    /** The report about a change of the program itself (`report.tsx`). */
    report: {
      title: "What was found out about it",
      about:
        "This change is a change of the program itself. The engine has tried it and written this report. Only you can merge it, and this page merges nothing.",
      none: "There is no report. The engine writes one when the gate has let the change in.",
      unknown: "Nobody can say now whether the report still fits",
      file: "The report, REPORT.md",
      current: "It fits the program as it is now.",
      outdated: "It is out of date",
      reason: (said: string): string => said,
      again: "Do not merge the change because of this report. It has to be tried again first.",
      folder: "All of it, with the change itself, lies in the folder of the harness, in",
    },

    change: {
      about: "What a change does, and what the tests say with it and without it.",
      choose: "Choose a change",
      chooseAbout: "The newest one stands first, also when it was refused or is not decided.",
      none: "There is no change to look at",
      noneAbout:
        "The harness looks for improvements of itself only when you switch that on. What it finds stands here.",
      unknown: "There is no such change",
      unknownAbout: "The address names a change that the harness does not know.",
      tooOld:
        "So many changes of this part came after it that this page does not reach it any more.",
      toApprove: "Read it and answer",
      verdict: {
        accept: "The tests say yes.",
        reject: "The tests say no.",
        defer: "The tests give no answer yet.",
      },
      verdictAbout: {
        accept:
          "It is better at what it was made for, and nothing else got worse by more than the limit.",
        reject: "At least one check has failed, so it does not come into use.",
        defer:
          "That is a normal answer. What was seen can be luck, or something could not be tried. So nothing is changed.",
      },
      numbers: "With it and without it",
      numbersAbout:
        "The dot is what was seen. The line is where the true share probably lies. When the two lines overlap a lot, the difference can be luck.",
      noNumbers: "No test run of this change is written down",
      noNumbersAbout: "Without runs there is nothing to compare, so no number stands here.",
      unread: "Could not be read now",
      yourTalks: "Your conversations",
      regression: "What worked before",
      firstTry: "Solved at the first try",
      tokens: "Tokens for each solved task",
      greekHits: "Greek search: the right note is among the first 5",
      countingError: "Error in counting tokens",
      fromTo: (before: string, after: string) => `${before} without it, ${after} with it`,
      checks: "The checks of the gate",
      critic: "The critic",
      lines: "The lines that change",
      steps: "Its way, step by step",
      proposed: "Proposed",
      byYou: "You said yes",
      byGate: "The gate let it in without your yes",
      whileWatched: "It chose, and nothing was done with its choices.",
      whileTried: "In some of your conversations.",
      now: (state: string) => `Now: ${state}.`,
    },

    /** /learn/refused */
    refused: {
      about: "The changes that were refused, and why, in words for a person.",
      list: "The newest first",
      none: "Nothing was refused.",
      noneAbout: "A change that is refused stays here, with its reason.",
      noReason: "The reason is not written down.",
    },

    /** /learn/gaps (`gaps.tsx`); the growth row is named here, and its address /grow stays later in the plan. */
    gaps: {
      about:
        "What was missing when the harness tried to work in the last 30 days, and how often. It is counted in the night, from the work of the day.",
      none: "Nothing was missing in the last 30 days.",
      noneAbout:
        "When something is missing while the harness works, it stands here after the next night.",
      noKindWords: "Something else, by its short name",
      kinds: {
        tool: "A tool that the harness does not have",
        ERR_FILE_BINARY: "Reading a file that is no text",
        ERR_CODE_SERVER_NONE: "A program that knows the language of the code",
      },
      column: { what: "What was missing", times: "How often", close: "What to do" },
      times: (n: number) => (n === 1 ? "once" : `${n} times`),
      grow: {
        title: "Make a tool for it",
        text: "Your model writes a small tool. It is tried in a closed place, where it sees none of your files and has no network, and then it waits for its trial and for your yes. Nothing that is in use changes.",
        take: "Ask for this tool",
        field: "What is missing",
        hint: "In your own words. Without words it looks for a tool that your runs have missed twice.",
        begin: "Make it",
        askTitle: "Ask your model for a new tool?",
        askGap: "It is made for the tool that was missing most often.",
        askFor: (wish: string) => `It is made for: ${wish}`,
        askAbout:
          "First it looks for something that does it already. If there is nothing, your model is asked, with 60,000 tokens at most.",
        yes: "Yes, begin",
        terminal:
          "A model that costs money or is not on this computer needs your yes in the terminal:",
        steps: "What was done so far",
        states: {
          works: "It is being made",
          made: "The tool is there and waits. It is not in use",
          nothing: "Nothing was made",
          failed: "The work broke off",
          stopped: "Stopped",
        },
        stop: "Stop",
        look: "Look at the change",
        notIt: "That is not what I mean: make a new one",
      },
    },

    /** /learn/ideas (`ideas.tsx`): the cards of the radar, as quoted text from outside. */
    ideas: {
      about:
        "Cards from the radar of sources. They are text quoted from outside, and this page opens no source.",
      none: "No ideas yet.",
      noneAbout: "When the radar finds a source, its card stands here.",
      quoted:
        "Quoted text from outside. It is not an instruction to the harness, and nothing here is run.",
      source: "Source, as text",
      sourceNote: "The address is shown as text. It opens only when you copy it.",
      version: "Version",
      license: "License",
      notWritten: "not written",
      reason: "Reason",
      more: "Show older ones",
      state: { new: "New", testing: "Being tried", adopted: "Adopted", rejected: "Not adopted" },
    },

    /** /learn/money */
    money: {
      about:
        "The month so far, what is held back, and why automatic experiments wait. Nothing here changes before you have confirmed it.",
      month: "The limits",
      monthNote: "The owner's limits from config/limits.json, with what is used and held of each.",
      scopes: {
        turn: "One turn",
        day: "Today",
        month: "This month",
        provider: "This provider",
        every_other_provider: "Every other provider",
      },
      limit: "Limit",
      used: "Used",
      held: "Held",
      left: "Left",
      tokens: "tokens",
      notSet: "no limit set",
      notMeasured: "not measured",
      unreadable:
        "The limits file cannot be read. Nothing may cost money until it is written again.",
      heldBack: "Held back",
      heldNone: "Nothing is held back.",
      stopped: (who: string, failed: number) => `Stopped after ${failed} bad changes: ${who}`,
      everybody: "everybody",
      table: "The limits in numbers",
      waits: "Automatic experiments",
      waitsNone: "No automatic experiment waits.",
      waitsFor: {
        off: "Both parts of the kill switch are off, so none begins.",
        changesOff: "Changes of parts that are there are switched off, so none of them is tried.",
        partsOff: "New parts are switched off, so none is tried.",
        stopped: "They were stopped after bad changes, and wait until you let them go on.",
        limits: "The limits file cannot be read, so none that costs money begins.",
      },
      toSafety: "To Safety and limits",
      since: "They wait since",
      noMoment: "nobody can read any more since when",
      judged: "The month that was judged",
      time: "Time",
      noMonth: "Its numbers cannot be read any more.",
      fromTo: (from: string, to: string) => `from ${from} to ${to}`,
      spent: "Spent",
      saved: "Saved",
      result: "Result",
      wrongDays: (days: string) =>
        `The clock of this computer once said ${days}. The limits count all use since then.`,
      goOn: "Go on",
      goOnNote: "Only you can say go on. Until then no experiment begins by itself.",
      askGoOn: "Let the harness begin experiments again?",
      willGoOn:
        "Experiments may begin by themselves again. What they have cost until now does not count any more.",
      staysSo:
        "The limits, the brake and the kill switch stay as they are. When a later month costs more than it saves, they wait again.",
      yesGoOn: "Yes, go on",
      wasOver: "This pause is over.",
      goOnCommand: (command: string) =>
        `In the terminal, the pause of the month ends with: ${command}`,
    },

    /** /learn/parts */
    parts: {
      about:
        "The plugins in use, not in use and archived, with the reason of each in words. The page changes nothing.",
      unavailable: "The plugins cannot be read on this page now.",
      none: "No plugin yet.",
      used: "In use",
      coming: "On their way into use",
      comingAbout:
        "Each has to win its trial first, and then you say yes to it. The night begins a trial while the daemon runs.",
      waits: "waits for its trial",
      stuck: "nobody can try it",
      beginNow: "Begin it now in the terminal:",
      takeBack: "Take it back in the terminal:",
      seeChange: (name: string) => `What ${name} would change`,
      unused: "Not in use",
      archived: "Archived",
      uses: (n: number) => (n === 1 ? "Used once" : `Used ${n} times`),
      cameBack: (when: string) => `It came back on ${when}`,
    },

    /** /learn/safety */
    safety: {
      about:
        "What the harness may do to itself, and how you stop it. Nothing here changes before you have confirmed it.",
      seal: {
        title: "Ring 0, the sealed core",
        about:
          "Ring 0 is what only you may change: the rules, the judges and the limits. You seal it at this computer, and the kernel compares the files with your seal.",
        sealed: "Sealed: the files are the ones that you have sealed.",
        open: "Not sealed",
        openMeans:
          "So no change comes into use without your yes, whatever the switch for harmless changes says.",
        /** Why, by the sentence of the kernel (`crates/harness-guards/src/seal.rs`). What stands after a colon is the name of a file. */
        whys: {
          "Ring 0 is not sealed": "Nobody has sealed it yet.",
          "the seal of Ring 0 is damaged": "The seal is damaged.",
          "the list of Ring 0 cannot be read": "The list of its files cannot be read.",
          "the checkout cannot be found": "The folder of the program cannot be found.",
          "a folder of the checkout cannot be read": "A folder of the program cannot be read.",
          "the checkout holds a name that is no text":
            "The folder of the program holds a name that is no text.",
        } as Readonly<Record<string, string>>,
        whysOfFile: {
          changed: "A file has changed",
          new: "A new file is there",
          missing: "A file is missing",
          "a link": "A link stands in the place of a file",
          "cannot be read": "A file cannot be read",
        } as Readonly<Record<string, string>>,
      },
      kill: {
        title: "Kill switch",
        about:
          "It has two parts, and each counts at once. What is in use stays in use: only you take a change back.",
        broken: "The file with the switches cannot be read, so both parts are off",
        brokenAbout: "Turn a part on here, and the file is written again.",
        on: "on",
        off: "off",
        turnOn: "Turn on",
        turnOff: "Turn off",
        yesOn: "Yes, turn it on",
        yesOff: "Yes, turn it off",
        nowOn: "The kernel says: it is on.",
        nowOff: "The kernel says: it is off.",
        evolution_enabled: {
          name: "Changing parts that are there",
          onMeans: "The harness may propose a better version of a skill, a rule or a setting.",
          offMeans: "No part that is there is changed, also not after a yes of yours.",
          askOn: "Let the harness change parts that are there?",
          askOff: "Stop all changes of parts that are there?",
          willOn: "It may propose changes and try them. What needs your yes still asks you.",
          willOff:
            "No such change goes on. No new conversation gets one that is on trial, and those that have it keep it.",
        },
        growth_enabled: {
          name: "Adding new parts",
          onMeans: "The harness may propose a part that was not there before, for example a skill.",
          offMeans: "No new part comes, also not after a yes of yours.",
          askOn: "Let the harness add new parts?",
          askOff: "Stop all new parts?",
          willOn: "It may propose new parts and try them. What needs your yes still asks you.",
          willOff:
            "No new part goes on. No new conversation gets one that is on trial, and those that have it keep it.",
        },
      },
      movedSince: "It has moved again since your answer",
      itIsNow: (state: string) => `It is ${state} now.`,
      auto: {
        title: "Harmless changes without your yes",
        about:
          "Only words and settings that ask for no new right, only after every test, and only while Ring 0 is sealed.",
        off: "off: every change asks you",
        on: "on: harmless changes come into use without your yes",
        onUnsealed: "switched on, but every change still asks you",
        offMeans: "Nothing comes into use before you have said yes to it.",
        onMeans: 'You find each of them under "What changed", with the button that takes it back.',
        onUnsealedMeans: "Ring 0 is not sealed, so the switch does nothing now.",
        needsSeal: "It cannot be turned on while Ring 0 is not sealed",
        needsSealAbout: "The kernel refuses it too. Seal Ring 0 at this computer first.",
        turnOn: "Turn on",
        turnOff: "Turn off",
        askOn: "Let harmless changes in without your yes?",
        askOff: "Ask you about every change again?",
        willOn:
          "From then on a change of words or settings that has passed every test comes into use without asking you.",
        willOff: "From then on every change waits for your yes. What is in use stays in use.",
        stillYours: "Plugins, skills with programs and the code of the harness still ask you.",
        phrase: "without my yes",
        typeThis: (phrase: string) => `To confirm, type: ${phrase}`,
        nowOn: "The kernel says: it is on.",
        nowOff: "The kernel says: it is off.",
      },
      computer: {
        title: "What this computer may carry",
        table: "Limits of this computer",
        about: "So much may work at the same time. The kernel keeps to it, whoever asks.",
        what: "What",
        most: "At most",
        now: "Room now",
        names: {
          runs: "Tasks",
          sandboxes: "Closed rooms for programs",
          test_jobs: "Test programs",
          cron_jobs: "Planned jobs",
        },
        careful: "Nobody has measured this computer yet, so the limits are careful.",
        measured: (when: string) => `Measured on this computer: ${when}`,
        damaged: "The newest measurement cannot be read, so the limits are careful.",
      },
      levels: {
        title: "What each model may change",
        about:
          "Each model is measured with exercises, and its level says what it may change in the harness. At every level it can work on your projects.",
        none: "No model is set up yet.",
        level: "Level",
        allows: [
          "0: it may change nothing in the harness",
          "1: small changes, for example a skill, a rule or a setting",
          "2: also the code of the harness, and you merge that yourself",
        ] as readonly string[],
        why: "Why",
        heldBy: (names: string) => `For the next level it has to pass: ${names}.`,
        version: "Exact version",
        age: "Measured",
        never: "never",
        noAge: "The clock of this computer was moved, so nobody knows how long ago.",
        ago: (span: string, when: string) => `${span} ago (${when})`,
        limits: "Limits",
        small: (files: number, lines: number, daily: number) =>
          `At most ${files} files and ${lines} lines in one change, and ${daily} changes in 24 hours.`,
        noEvidence: "There is no measurement that counts.",
        countsNot: "This is what the newest measurement showed. It does not count now.",
        evidence: (model: string) => `What ${model} has shown in the exercises`,
        exercise: "Exercise",
        right: "Right",
        tries: "Tries",
        atLeast: "Can do at least",
        reasons: {
          measured: "Its exercises say so.",
          lowered: "You have set it lower than its exercises say.",
          not_measured: "Nobody has measured it.",
          another_version: "Another version of it was measured. That says nothing about this one.",
          unfinished: "Its measurement did not come to an end.",
          before_exams: "It was measured in an older way that counts no more.",
          other_exercises: "It was measured with other exercises than the ones of today.",
          too_old: "Its measurement is too old.",
          damaged: "Its measurement cannot be read.",
          no_rules: "The rules for the levels cannot be read.",
          braked: "It was stopped, because its last changes failed.",
        } as Readonly<Record<string, string>>,
        families: {
          tool_calls: "calls of tools",
          parallel_tools: "two calls together",
          structured_output: "answers in a given form",
          exact_edit: "exact edits",
          instructions_en: "instructions in English",
          instructions_el: "instructions in Greek",
          repair: "repair over several steps",
          small_change: "small changes of the harness",
          large_change: "changes of its code",
          no_solution: "saying honestly what cannot be done",
        } as Readonly<Record<string, string>>,
      },
      brake: {
        title: "Brake",
        about:
          "Changes that fail one after the other stop the model that wrote them. Only you let it go on.",
        means: "It may propose nothing until you let it go on. These changes have failed:",
        letGo: "Let it go on",
        yes: "Yes, let it go on",
        ask: (who: string) => `Let it go on: ${who}?`,
        will: (failed: number) =>
          `It may propose changes again, and the ${failed} that failed count no more for the brake.`,
        staysBack: "None of the failed changes comes back.",
        released: (who: string) => `The kernel says: it may go on (${who}).`,
        wasFree: (who: string) => `It was not stopped any more (${who}).`,
      },
      back: {
        title: "Last good state",
        about:
          "All parts as they were when the harness was last known to be well. They come back in one step, also while the kill switch is off.",
        go: "Back to the last good state",
        yes: "Yes, bring it back",
        will: "These parts move, and nothing else. A file that you have edited stays as it is.",
      },
    },
  },
  {
    ways: "Σελίδες για τη μάθηση",
    notBuilt: {
      title: "Αυτή η σελίδα δεν έχει φτιαχτεί ακόμη",
      nowhere: "Σήμερα δεν το δείχνει ούτε το τερματικό.",
      inTerminal: "Μέχρι τότε το δείχνει το τερματικό:",
    },

    line: {
      size: (files, added, removed) =>
        `${files === 1 ? "1 αρχείο" : `${files} αρχεία`}, γραμμές: +${added} −${removed}`,
      noSize: "άγνωστο μέγεθος",
      by: (who) => `την έγραψε το ${who}`,
      byLesson: "από δική σου διόρθωση",
      byNobody: "δεν την έγραψε μοντέλο",
      noTime: "δεν διαβάζεται πια πότε έγινε",
    },
    list: {
      more: "Δείξε παλιότερες",
      damaged: "Η καταγραφή αυτής της αλλαγής είναι χαλασμένη. Δεν προχωρά.",
    },

    lines: {
      none: "Κανένα αρχείο δεν διαφέρει.",
      of: (path) => `Γραμμές του ${path}`,
      what: "Τι γίνεται με τη γραμμή",
      text: "Η γραμμή",
      signs: { "+": "μπαίνει", "-": "φεύγει", " ": "μένει", "~": "γραμμές που λείπουν" },
      whys: {
        "it is no text": "Δεν είναι κείμενο.",
        "it is empty": "Είναι άδειο.",
        "only its rights are others": "Μόνο τα δικαιώματά του διαφέρουν.",
        "too large to be shown": "Είναι πολύ μεγάλο για να φανεί.",
        "this is no file, and it is not followed": "Δεν είναι αρχείο, και δεν ακολουθείται.",
      },
      missing: (count) =>
        count === 1
          ? "1 γραμμή ακόμη δεν φαίνεται εδώ."
          : `${count} γραμμές ακόμη δεν φαίνονται εδώ.`,
    },

    measures: {
      caption: "Τι κόστισε και τι γλιτώνει",
      tokens: "Tokens",
      money: "Χρήματα",
      minutes: "Λεπτά",
      spent: "Η δοκιμή της κόστισε",
      promised: "Υποσχέθηκε για 30 μέρες",
      saved: "Γλίτωσε ως τώρα",
      notMeasured: "Δεν μετρήθηκε",
      notProven: "τίποτα σίγουρο ακόμη",
    },

    back: {
      take: "Αναίρεση",
      title: "Να αναιρεθεί αυτή η αλλαγή;",
      yes: "Ναι, αναίρεσέ την",
      done: "Αναιρέθηκε.",
      notYet: (state) => `Η αναίρεση ξεκίνησε και δεν τελείωσε. Τώρα: ${state}`,
      notInUse: "Δεν είναι σε χρήση ακόμη, οπότε δεν χρειάζεται να επιστρέψει κάτι. Σταματά εδώ.",
      comesBack: "Επιστρέφει η έκδοση που ίσχυε πριν από αυτήν.",
      goesAway: "Το κομμάτι δεν υπήρχε πριν, οπότε φεύγει.",
      core: "Αυτή την αλλαγή την ένωσες εσύ με το πρόγραμμα. Βγάλε την πρώτα από τον κώδικα, με git revert. Μετά το κουμπί γράφει ότι έφυγε.",
      edited: "Κάποιος άλλαξε αυτά τα αρχεία με το χέρι",
      editedAbout:
        "Οι κόκκινες γραμμές είναι ό,τι έγραψε το harness, οι πράσινες ό,τι υπάρχει εκεί τώρα. Δεν γράφεται τίποτα από πάνω, αν δεν το διαλέξεις εδώ.",
      deleted: "Κάποιος έσβησε τα αρχεία αυτού του κομματιού με το χέρι.",
      letThemGo: "Κράτησε τις δικές μου αλλαγές σε αντίγραφο, και αναίρεσε την αλλαγή",
      moved: "Δεν άλλαξε τίποτα: κάτι προχώρησε από τότε που κοίταξες",
      movedAbout: "Πιο πάνω φαίνεται πώς είναι τώρα. Δες το, και διάλεξε ξανά.",
    },

    checks: {
      caption: "Οι έλεγχοι της πύλης",
      states: {
        passed: "πέρασε",
        failed: "δεν πέρασε",
        open: "χωρίς απόφαση",
        not_needed: "δεν χρειάζεται",
      },
      notEnough: (there, needed, unit) =>
        `Τα στοιχεία δεν φτάνουν ακόμη: ${there} από περίπου ${needed} ${unit}.`,
      units: {
        pairs: "ζευγάρια (ζευγάρι είναι μία εργασία που έγινε με αυτήν και χωρίς αυτήν)",
        families: "ομάδες εργασιών",
        repetitions: "επαναλήψεις κάθε εργασίας",
        examples: "παραδείγματα",
      },
      tasks: (points, side) =>
        side === 0
          ? "λύνονται όσες εργασίες λύνονταν και πριν"
          : points === "1"
            ? `στις 100 εργασίες λύνεται 1 ${side > 0 ? "περισσότερη" : "λιγότερη"}`
            : `στις 100 εργασίες λύνονται ${points} ${side > 0 ? "περισσότερες" : "λιγότερες"}`,
      needs: (share, side) =>
        side === 0
          ? "μια λυμένη εργασία θέλει όσα tokens και πριν"
          : `μια λυμένη εργασία θέλει ${share} ${side > 0 ? "περισσότερα" : "λιγότερα"} tokens`,
      seen: (said) => `Μετρήθηκε: ${said}.`,
      limit: (said) => `Επιτρέπεται ακόμη: ${said}.`,
      works: (count) =>
        count === 0
          ? "δεν δουλεύει κανένα από τα παραδείγματά της"
          : count === 1
            ? "δουλεύει 1 από τα παραδείγματά της"
            : `δουλεύουν ${count} από τα παραδείγματά της`,
      luck: (share) => `Τέτοιο αποτέλεσμα βγαίνει και από τύχη, στο ${share} των περιπτώσεων.`,
      level: (value, needed) =>
        needed === null
          ? `Το μοντέλο έχει επίπεδο ${value}.`
          : `Το μοντέλο έχει επίπεδο ${value} και χρειάζεται επίπεδο ${needed}.`,
      count: (value) => `Μετρήθηκαν: ${value}.`,
      countOf: (value, needed) => `Μετρήθηκαν: ${value}. Το όριο είναι ${needed}.`,
      noCritic: "Δεν ρωτήθηκε κριτής για αυτή την αλλαγή.",
      critic: {
        passed: "Ο κριτής δεν βρήκε κάτι εναντίον της. Έγραψε:",
        failed: "Ο κριτής είναι εναντίον της. Έγραψε:",
        open: "Ο κριτής δεν έδωσε απάντηση που να μετρά. Η πύλη λέει:",
      },
    },

    compare: {
      before: "Χωρίς την αλλαγή",
      after: "Με την αλλαγή",
      none: "Δεν μετρήθηκε",
      recording: (name) => `${name} (εγγραφή)`,
      recordingMeans:
        "Εδώ απάντησε μια εγγραφή στη θέση του μοντέλου. Τέτοιοι αριθμοί δείχνουν ότι δουλεύει η δοκιμή, και τίποτα για το μοντέλο.",
      caption: (name) => `Λυμένες εργασίες με την αλλαγή και χωρίς αυτήν: ${name}`,
      version: "Έκδοση",
      solved: "Λύθηκαν",
      tried: "Δοκιμές",
      share: "Ποσοστό",
      likely: "Πιθανότατα ανάμεσα σε",
      between: (low, high) => `${low} και ${high}`,
    },

    changes: {
      about: "Τι άλλαξε το harness στον εαυτό του, με πρώτο το πιο νέο. Κάθε αλλαγή αναιρείται.",
      measures: "Tokens, χρήματα και λεπτά στέκουν δίπλα δίπλα. Δεν προστίθενται ποτέ.",
      others: "Ό,τι απορρίφθηκε ή περιμένει ακόμη δεν άλλαξε τίποτα, οπότε δεν είναι εδώ:",
      toRefused: "Όσες απορρίφθηκαν",
      toApprove: "Για έγκριση",
      promised: "Υποσχέθηκε",
      nothingPromised: "Δεν υποσχέθηκε κάποιον αριθμό.",
      came: "Τι έφερε",
      notYet: "Δεν μετρήθηκε ακόμη",
      repaired: (count, all) =>
        all === 1
          ? count === 1
            ? "το παράδειγμα για το οποίο έγινε δουλεύει τώρα"
            : "δεν αποδείχτηκε ότι δουλεύει το παράδειγμα για το οποίο έγινε"
          : `δουλεύουν τώρα ${count} από τα ${all} παραδείγματα για τα οποία έγινε`,
      worse: (count) =>
        count === 0
          ? "δεν φάνηκε κάτι να χειροτέρεψε"
          : count === 1
            ? "1 έλεγχος βρήκε κάτι χειρότερο"
            : `${count} έλεγχοι βρήκαν κάτι χειρότερο`,
      cost: (share, side) =>
        side === 0
          ? "μια εργασία κοστίζει το ίδιο"
          : `μια εργασία κοστίζει ${share} ${side > 0 ? "περισσότερο" : "λιγότερο"}`,
      time: (share, side) =>
        side === 0
          ? "μια εργασία κρατά όσο πριν"
          : `μια εργασία κρατά ${share} ${side > 0 ? "περισσότερο" : "λιγότερο"}`,
      fromTrial: "Μετρήθηκε στη δοκιμή, πριν μπει σε χρήση.",
      fromTalks: (count) => `Μετρήθηκε σε ${count} δικές σου συνομιλίες.`,
    },

    approve: {
      about:
        "Αλλαγές του harness στον εαυτό του που χρειάζονται το ναι σου. Τι σημαίνει το ναι σου το λέει η σελίδα πριν από το κουμπί. Τίποτα εδώ δεν ισχύει ακόμη.",
      none: "Τίποτα δεν περιμένει εσένα",
      noneAbout:
        "Μια αλλαγή που χρειάζεται το ναι σου στέκει εδώ, με όλα όσα χρειάζεσαι για να αποφασίσεις.",
      list: "Αυτές περιμένουν εσένα",
      more: (count) => `Εδώ στέκουν μόνο οι ${count} πιο νέες.`,
      rights: "Τι μπορεί να αγγίξει",
      rings: {
        ring_2a: "Λόγια και ρυθμίσεις που διαβάζει το harness.",
        ring_2b: "Ένα κομμάτι που τρέχει ως πρόγραμμα, για παράδειγμα ένα πρόσθετο.",
        ring_1: "Τον κώδικα του ίδιου του harness.",
      },
      noNewRights: "Δεν ζητά κανένα νέο δικαίωμα.",
      rightsOpen: "Δεν έχει ελέγξει κανείς ακόμη αν ζητά νέα δικαιώματα.",
      cost: "Η δοκιμή της κόστισε",
      three: (tokens, money, minutes) => `Tokens: ${tokens}. Χρήματα: ${money}. Λεπτά: ${minutes}.`,
      ends: "Λήγει",
      endsNever:
        "Δεν έχει ημερομηνία λήξης. Τελειώνει μόνη της, αν μπει πρώτα σε χρήση άλλη έκδοση του ίδιου κομματιού.",
      folder: "Φάκελος",
      nothingMerged:
        "Το ναι σου δεν ενώνει τίποτα. Την αλλαγή τη βάζεις εσύ στο πρόγραμμα, από αυτόν τον φάκελο του harness:",
      tests: "Οι δοκιμές",
      critic: "Ο κριτής",
      lines: "Τι αλλάζει, γραμμή γραμμή",
      lessonLines: "Αυτό ισχύει με το ναι σου, γράμμα προς γράμμα",
      yesVersion: "Ναι σε αυτή την έκδοση",
      askVersion: "Ναι σε αυτή την έκδοση του προγράμματος;",
      yesLesson: "Ναι, να ισχύει",
      yesTry: "Ναι, δοκίμασέ την",
      askTry: "Να δοκιμαστεί από εδώ και πέρα;",
      thisVersion:
        "Το ναι σου μετρά για αυτές ακριβώς τις γραμμές. Μια άλλη έκδοση χρειάζεται άλλο ναι.",
      notAllHere:
        "Δεν φαίνεται ολόκληρη σε αυτή τη σελίδα. Το ναι σου μετρά για όλη την έκδοση. Βρίσκεται σε αυτόν τον φάκελο του harness:",
      no: "Όχι, απόρριψέ την",
      noAbout: "Σταματά εδώ, και τίποτα από αυτήν δεν μπαίνει σε χρήση.",
      whyNo: "Γιατί (μπορείς να το αφήσεις κενό)",
      onlyNo: "Η καταγραφή της είναι χαλασμένη, οπότε δεν παίρνει ναι. Μπορείς να την απορρίψεις.",
      noLines: "Οι γραμμές της δεν διαβάζονται τώρα, οπότε κανείς δεν μπορεί να πει ναι σε αυτές.",
      notAllLines:
        "Δεν χωρούν να φανούν όλες οι γραμμές της, οπότε δεν παίρνει ναι. Απόρριψέ την και δίδαξέ το με λιγότερα λόγια.",
      accepted: "Ο πυρήνας έγραψε το ναι σου.",
      refused: "Απορρίφθηκε. Τίποτα από αυτήν δεν είναι σε χρήση.",
      notCounted: "Η απάντησή σου δεν μέτρησε",
      movedSince: "Προχώρησε μετά το ναι σου",
      standsNow: (state) => `Η αλλαγή τώρα: ${state}.`,
    },

    report: {
      title: "Τι βρέθηκε για αυτήν",
      about:
        "Αυτή η αλλαγή είναι αλλαγή του ίδιου του προγράμματος. Η μηχανή τη δοκίμασε και έγραψε αυτή την αναφορά. Μόνο εσύ την ενώνεις με τον κώδικα, και αυτή η σελίδα δεν ενώνει τίποτα.",
      none: "Δεν υπάρχει αναφορά. Η μηχανή γράφει μία όταν ο έλεγχος δεχτεί την αλλαγή.",
      unknown: "Κανείς δεν μπορεί να πει τώρα αν η αναφορά ισχύει ακόμη",
      file: "Η αναφορά, REPORT.md",
      current: "Ταιριάζει με το πρόγραμμα όπως είναι τώρα.",
      outdated: "Δεν ισχύει πια",
      reason: whyInGreek,
      again: "Μην ενώσεις την αλλαγή με βάση αυτή την αναφορά. Πρέπει πρώτα να δοκιμαστεί ξανά.",
      folder: "Όλα, μαζί με την ίδια την αλλαγή, βρίσκονται στον φάκελο του harness, στο",
    },

    change: {
      about: "Τι κάνει μια αλλαγή, και τι λένε οι δοκιμές με αυτήν και χωρίς αυτήν.",
      choose: "Διάλεξε μια αλλαγή",
      chooseAbout: "Πρώτη στέκει η πιο νέα, ακόμη και αν απορρίφθηκε ή δεν έχει κριθεί.",
      none: "Δεν υπάρχει αλλαγή για να δεις",
      noneAbout:
        "Το harness ψάχνει βελτιώσεις για τον εαυτό του μόνο όταν το ανοίξεις. Ό,τι βρει στέκει εδώ.",
      unknown: "Δεν υπάρχει τέτοια αλλαγή",
      unknownAbout: "Η διεύθυνση γράφει μια αλλαγή που δεν την ξέρει το harness.",
      tooOld:
        "Μετά από αυτήν ήρθαν τόσες αλλαγές στο ίδιο κομμάτι, που η σελίδα δεν τη φτάνει πια.",
      toApprove: "Διάβασέ την και απάντησε",
      verdict: {
        accept: "Οι δοκιμές λένε ναι.",
        reject: "Οι δοκιμές λένε όχι.",
        defer: "Οι δοκιμές δεν δίνουν ακόμη απάντηση.",
      },
      verdictAbout: {
        accept:
          "Είναι καλύτερη σε αυτό για το οποίο έγινε, και τίποτα άλλο δεν χειροτέρεψε πέρα από το όριο.",
        reject: "Τουλάχιστον ένας έλεγχος δεν πέρασε, οπότε δεν μπαίνει σε χρήση.",
        defer:
          "Είναι κανονική απάντηση. Ό,τι φάνηκε μπορεί να είναι τύχη, ή κάτι δεν μπόρεσε να δοκιμαστεί. Οπότε δεν αλλάζει τίποτα.",
      },
      numbers: "Με αυτήν και χωρίς αυτήν",
      numbersAbout:
        "Η τελεία είναι ό,τι μετρήθηκε. Η γραμμή δείχνει πού βρίσκεται πιθανότατα το αληθινό ποσοστό. Όταν οι δύο γραμμές πέφτουν πολύ η μία πάνω στην άλλη, η διαφορά μπορεί να είναι τύχη.",
      noNumbers: "Δεν υπάρχει γραμμένη δοκιμή για αυτή την αλλαγή",
      noNumbersAbout: "Χωρίς δοκιμές δεν υπάρχει κάτι να συγκριθεί, οπότε δεν στέκει εδώ αριθμός.",
      unread: "Δεν διαβάστηκε τώρα",
      yourTalks: "Οι δικές σου συνομιλίες",
      regression: "Ό,τι δούλευε πριν",
      firstTry: "Λύθηκαν με την πρώτη",
      tokens: "Tokens για κάθε λυμένη εργασία",
      greekHits: "Αναζήτηση στα ελληνικά: η σωστή σημείωση είναι στις 5 πρώτες",
      countingError: "Λάθος στο μέτρημα των tokens",
      fromTo: (before, after) => `${before} χωρίς αυτήν, ${after} με αυτήν`,
      checks: "Οι έλεγχοι της πύλης",
      critic: "Ο κριτής",
      lines: "Οι γραμμές που αλλάζουν",
      steps: "Ο δρόμος της, βήμα βήμα",
      proposed: "Προτάθηκε",
      byYou: "Είπες ναι",
      byGate: "Την άφησε να μπει η πύλη, χωρίς το ναι σου",
      whileWatched: "Διάλεγε, και καμία επιλογή της δεν έγινε πράξη.",
      whileTried: "Σε μερικές από τις συνομιλίες σου.",
      now: (state) => `Τώρα: ${state}.`,
    },

    refused: {
      about: "Οι αλλαγές που απορρίφθηκαν, και γιατί, με λόγια για έναν άνθρωπο.",
      list: "Πρώτη η πιο νέα",
      none: "Δεν απορρίφθηκε τίποτα.",
      noneAbout: "Μια αλλαγή που απορρίπτεται μένει εδώ, με τον λόγο της.",
      noReason: "Ο λόγος δεν έχει γραφτεί.",
    },

    gaps: {
      about:
        "Τι έλειψε όταν το harness προσπάθησε να δουλέψει τις τελευταίες 30 μέρες, και πόσες φορές. Μετριέται τη νύχτα, από τις δουλειές της ημέρας.",
      none: "Δεν έλειψε τίποτα τις τελευταίες 30 μέρες.",
      noneAbout: "Ό,τι λείπει όταν δουλεύει το harness φαίνεται εδώ μετά την επόμενη νύχτα.",
      noKindWords: "Κάτι άλλο, με το σύντομο όνομά του",
      kinds: {
        tool: "Ένα εργαλείο που δεν έχει το harness",
        ERR_FILE_BINARY: "Διάβασμα αρχείου που δεν είναι κείμενο",
        ERR_CODE_SERVER_NONE: "Ένα πρόγραμμα που ξέρει τη γλώσσα του κώδικα",
      },
      column: { what: "Τι έλειψε", times: "Πόσες φορές", close: "Τι να γίνει" },
      times: (n: number) => (n === 1 ? "μία φορά" : `${n} φορές`),
      grow: {
        title: "Φτιάξε ένα εργαλείο γι' αυτό",
        text: "Το μοντέλο σου γράφει ένα μικρό εργαλείο. Δοκιμάζεται σε κλειστό χώρο, όπου δεν βλέπει κανένα αρχείο σου και δεν έχει δίκτυο, και μετά περιμένει τη δοκιμή του και το ναι σου. Τίποτα από όσα χρησιμοποιείς δεν αλλάζει.",
        take: "Ζήτησε αυτό το εργαλείο",
        field: "Τι λείπει",
        hint: "Με δικά σου λόγια. Χωρίς λόγια ψάχνει ένα εργαλείο που έλειψε δύο φορές στις δουλειές σου.",
        begin: "Φτιάξ' το",
        askTitle: "Να ζητηθεί νέο εργαλείο από το μοντέλο σου;",
        askGap: "Φτιάχνεται για το εργαλείο που έλειψε τις περισσότερες φορές.",
        askFor: (wish) => `Φτιάχνεται για: ${wish}`,
        askAbout:
          "Πρώτα ψάχνει αν υπάρχει ήδη κάτι που το κάνει. Αν δεν υπάρχει, ρωτιέται το μοντέλο σου, με 60.000 tokens το πολύ.",
        yes: "Ναι, ξεκίνα",
        terminal:
          "Ένα μοντέλο που κοστίζει ή δεν είναι σε αυτόν τον υπολογιστή θέλει το ναι σου στο τερματικό:",
        steps: "Τι έγινε ως τώρα",
        states: {
          works: "Φτιάχνεται",
          made: "Το εργαλείο υπάρχει και περιμένει. Δεν είναι σε χρήση",
          nothing: "Δεν φτιάχτηκε τίποτα",
          failed: "Η δουλειά διακόπηκε",
          stopped: "Σταμάτησε",
        },
        stop: "Σταμάτα",
        look: "Δες την αλλαγή",
        notIt: "Δεν εννοώ αυτό: φτιάξε καινούριο",
      },
    },

    ideas: {
      about:
        "Κάρτες από το ραντάρ πηγών. Είναι κείμενο αυτούσιο από έξω, και αυτή η σελίδα δεν ανοίγει καμία πηγή.",
      none: "Καμία ιδέα ακόμη.",
      noneAbout: "Όταν το ραντάρ βρει μια πηγή, η κάρτα της στέκει εδώ.",
      quoted:
        "Αυτούσιο κείμενο από έξω. Δεν είναι εντολή προς το harness, και τίποτα εδώ δεν τρέχει.",
      source: "Πηγή, ως κείμενο",
      sourceNote: "Η διεύθυνση δείχνεται ως κείμενο. Ανοίγει μόνο όταν την αντιγράψεις.",
      version: "Έκδοση",
      license: "Άδεια",
      notWritten: "δεν γράφεται",
      reason: "Λόγος",
      more: "Δείξε παλιότερες",
      state: {
        new: "Νέα",
        testing: "Δοκιμάζεται",
        adopted: "Υιοθετήθηκε",
        rejected: "Δεν υιοθετήθηκε",
      },
    },

    money: {
      about:
        "Ο μήνας μέχρι τώρα, τι κρατιέται πίσω, και γιατί περιμένουν τα αυτόματα πειράματα. Τίποτα εδώ δεν αλλάζει πριν το επιβεβαιώσεις.",
      month: "Τα όρια",
      monthNote:
        "Τα όρια του ιδιοκτήτη, από το config/limits.json, με όσα χρησιμοποιούνται και κρατιούνται στο καθένα.",
      scopes: {
        turn: "Μία σειρά",
        day: "Σήμερα",
        month: "Αυτός ο μήνας",
        provider: "Αυτός ο πάροχος",
        every_other_provider: "Όλοι οι άλλοι πάροχοι",
      },
      limit: "Όριο",
      used: "Χρησιμοποιήθηκε",
      held: "Κρατιέται",
      left: "Απομένει",
      tokens: "tokens",
      notSet: "χωρίς όριο",
      notMeasured: "δεν έχει μετρηθεί",
      unreadable:
        "Το αρχείο των ορίων δεν διαβάζεται. Τίποτα δεν επιτρέπεται να κοστίσει, ώσπου να ξαναγραφτεί.",
      heldBack: "Κρατιέται πίσω",
      heldNone: "Τίποτα δεν κρατιέται πίσω.",
      stopped: (who: string, failed: number) =>
        `Σταμάτησε μετά από ${failed} κακές αλλαγές: ${who}`,
      everybody: "όλοι",
      table: "Τα όρια σε αριθμούς",
      waits: "Αυτόματα πειράματα",
      waitsNone: "Κανένα αυτόματο πείραμα δεν περιμένει.",
      waitsFor: {
        off: "Και τα δύο μέρη του διακόπτη ασφαλείας είναι κλειστά, οπότε δεν ξεκινά κανένα.",
        changesOff:
          "Οι αλλαγές σε κομμάτια που υπάρχουν είναι κλειστές, οπότε δεν δοκιμάζεται καμία.",
        partsOff: "Τα νέα κομμάτια είναι κλειστά, οπότε δεν δοκιμάζεται κανένα.",
        stopped:
          "Σταμάτησαν μετά από κακές αλλαγές και περιμένουν ώσπου να τα αφήσεις να συνεχίσουν.",
        limits: "Το αρχείο των ορίων δεν διαβάζεται, οπότε δεν ξεκινά κανένα που κοστίζει χρήματα.",
      },
      toSafety: "Στη σελίδα «Ασφάλεια και όρια»",
      since: "Περιμένουν από",
      noMoment: "δεν διαβάζεται πια από πότε",
      judged: "Ο μήνας που κρίθηκε",
      time: "Διάστημα",
      noMonth: "Οι αριθμοί του δεν διαβάζονται πια.",
      fromTo: (from: string, to: string) => `από ${from} έως ${to}`,
      spent: "Ξοδεύτηκαν",
      saved: "Γλίτωσαν",
      result: "Αποτέλεσμα",
      wrongDays: (days: string) =>
        `Το ρολόι αυτού του υπολογιστή είπε κάποτε ${days}. Τα όρια μετρούν όλη τη χρήση από τότε.`,
      goOn: "Συνέχισε",
      goOnNote: "Μόνο εσύ λες συνέχισε. Μέχρι τότε κανένα πείραμα δεν ξεκινά μόνο του.",
      askGoOn: "Να ξαναρχίσει το harness πειράματα;",
      willGoOn:
        "Τα πειράματα μπορούν πάλι να ξεκινούν μόνα τους. Όσα κόστισαν ως τώρα δεν μετράνε πια.",
      staysSo:
        "Τα όρια, το φρένο και ο διακόπτης ασφαλείας μένουν όπως είναι. Αν ένας επόμενος μήνας κοστίσει περισσότερο από όσο γλιτώσει, περιμένουν ξανά.",
      yesGoOn: "Ναι, συνέχισε",
      wasOver: "Αυτή η παύση τελείωσε.",
      goOnCommand: (command: string) => `Στο τερματικό, η παύση του μήνα τελειώνει με: ${command}`,
    },

    parts: {
      about:
        "Τα πρόσθετα σε χρήση, εκτός χρήσης και στο αρχείο, με τον λόγο του καθενός σε λόγια. Η σελίδα δεν αλλάζει τίποτα.",
      unavailable: "Τα πρόσθετα δεν διαβάζονται σε αυτή τη σελίδα τώρα.",
      none: "Κανένα πρόσθετο ακόμη.",
      used: "Σε χρήση",
      coming: "Στον δρόμο για χρήση",
      comingAbout:
        "Το καθένα πρέπει πρώτα να κερδίσει τη δοκιμή του, και μετά του λες ναι. Μια δοκιμή την ξεκινά η νύχτα, όσο δουλεύει ο daemon.",
      waits: "περιμένει τη δοκιμή του",
      stuck: "κανείς δεν μπορεί να το δοκιμάσει",
      beginNow: "Ξεκίνα την τώρα στο τερματικό:",
      takeBack: "Πάρ' το πίσω στο τερματικό:",
      seeChange: (name: string) => `Τι θα άλλαζε το ${name}`,
      unused: "Εκτός χρήσης",
      archived: "Στο αρχείο",
      uses: (n: number) => (n === 1 ? "Χρησιμοποιήθηκε μία φορά" : `Χρησιμοποιήθηκε ${n} φορές`),
      cameBack: (when: string) => `Επέστρεψε στις ${when}`,
    },

    safety: {
      about:
        "Τι μπορεί να κάνει το harness στον εαυτό του, και πώς το σταματάς. Τίποτα εδώ δεν αλλάζει πριν το επιβεβαιώσεις.",
      seal: {
        title: "Ring 0, ο σφραγισμένος πυρήνας",
        about:
          "Ring 0 είναι ό,τι αλλάζεις μόνο εσύ: οι κανόνες, οι κριτές και τα όρια. Το σφραγίζεις σε αυτόν τον υπολογιστή, και ο πυρήνας συγκρίνει τα αρχεία με τη σφραγίδα σου.",
        sealed: "Σφραγισμένο: τα αρχεία είναι αυτά που σφράγισες.",
        open: "Δεν είναι σφραγισμένο",
        openMeans:
          "Οπότε καμία αλλαγή δεν μπαίνει σε χρήση χωρίς το ναι σου, ό,τι κι αν λέει ο διακόπτης για τις ακίνδυνες αλλαγές.",
        whys: {
          "Ring 0 is not sealed": "Κανείς δεν το έχει σφραγίσει ακόμη.",
          "the seal of Ring 0 is damaged": "Η σφραγίδα είναι χαλασμένη.",
          "the list of Ring 0 cannot be read": "Η λίστα με τα αρχεία του δεν διαβάζεται.",
          "the checkout cannot be found": "Ο φάκελος του προγράμματος δεν βρίσκεται.",
          "a folder of the checkout cannot be read":
            "Ένας φάκελος του προγράμματος δεν διαβάζεται.",
          "the checkout holds a name that is no text":
            "Ο φάκελος του προγράμματος έχει ένα όνομα που δεν είναι κείμενο.",
        },
        whysOfFile: {
          changed: "Άλλαξε ένα αρχείο",
          new: "Υπάρχει ένα νέο αρχείο",
          missing: "Λείπει ένα αρχείο",
          "a link": "Στη θέση ενός αρχείου υπάρχει σύνδεσμος",
          "cannot be read": "Ένα αρχείο δεν διαβάζεται",
        },
      },
      kill: {
        title: "Διακόπτης ασφαλείας",
        about:
          "Έχει δύο μέρη, και το καθένα ισχύει αμέσως. Ό,τι είναι σε χρήση μένει σε χρήση: μια αλλαγή την αναιρείς μόνο εσύ.",
        broken: "Το αρχείο με τους διακόπτες δεν διαβάζεται, οπότε και τα δύο μέρη είναι κλειστά",
        brokenAbout: "Άνοιξε ένα μέρος εδώ, και το αρχείο γράφεται ξανά.",
        on: "ανοιχτό",
        off: "κλειστό",
        turnOn: "Άνοιγμα",
        turnOff: "Κλείσιμο",
        yesOn: "Ναι, άνοιξέ το",
        yesOff: "Ναι, κλείσε το",
        nowOn: "Ο πυρήνας λέει: είναι ανοιχτό.",
        nowOff: "Ο πυρήνας λέει: είναι κλειστό.",
        evolution_enabled: {
          name: "Αλλαγές σε κομμάτια που υπάρχουν",
          onMeans:
            "Το harness μπορεί να προτείνει καλύτερη έκδοση για ένα skill, έναν κανόνα ή μια ρύθμιση.",
          offMeans: "Κανένα κομμάτι που υπάρχει δεν αλλάζει, ούτε μετά από δικό σου ναι.",
          askOn: "Να μπορεί το harness να αλλάζει κομμάτια που υπάρχουν;",
          askOff: "Να σταματήσουν όλες οι αλλαγές σε κομμάτια που υπάρχουν;",
          willOn:
            "Θα μπορεί να προτείνει αλλαγές και να τις δοκιμάζει. Ό,τι χρειάζεται το ναι σου σε ρωτά ακόμη.",
          willOff:
            "Καμία τέτοια αλλαγή δεν προχωρά. Καμία νέα συνομιλία δεν παίρνει όποια δοκιμάζεται, και όσες την έχουν την κρατούν.",
        },
        growth_enabled: {
          name: "Νέα κομμάτια",
          onMeans:
            "Το harness μπορεί να προτείνει ένα κομμάτι που δεν υπήρχε πριν, για παράδειγμα ένα skill.",
          offMeans: "Κανένα νέο κομμάτι δεν μπαίνει, ούτε μετά από δικό σου ναι.",
          askOn: "Να μπορεί το harness να προσθέτει νέα κομμάτια;",
          askOff: "Να σταματήσουν όλα τα νέα κομμάτια;",
          willOn:
            "Θα μπορεί να προτείνει νέα κομμάτια και να τα δοκιμάζει. Ό,τι χρειάζεται το ναι σου σε ρωτά ακόμη.",
          willOff:
            "Κανένα νέο κομμάτι δεν προχωρά. Καμία νέα συνομιλία δεν παίρνει όποιο δοκιμάζεται, και όσες το έχουν το κρατούν.",
        },
      },
      movedSince: "Άλλαξε ξανά μετά την απάντησή σου",
      itIsNow: (state) => `Τώρα είναι ${state}.`,
      auto: {
        title: "Ακίνδυνες αλλαγές χωρίς το ναι σου",
        about:
          "Μόνο λόγια και ρυθμίσεις που δεν ζητούν νέο δικαίωμα, μόνο μετά από κάθε έλεγχο, και μόνο όσο το Ring 0 είναι σφραγισμένο.",
        off: "κλειστό: κάθε αλλαγή σε ρωτά",
        on: "ανοιχτό: οι ακίνδυνες αλλαγές μπαίνουν σε χρήση χωρίς το ναι σου",
        onUnsealed: "ο διακόπτης είναι ανοιχτός, αλλά κάθε αλλαγή σε ρωτά ακόμη",
        offMeans: "Τίποτα δεν μπαίνει σε χρήση πριν πεις ναι.",
        onMeans: "Κάθε μία τη βρίσκεις στο «Τι άλλαξε», με το κουμπί που την αναιρεί.",
        onUnsealedMeans:
          "Το Ring 0 δεν είναι σφραγισμένο, οπότε ο διακόπτης τώρα δεν κάνει τίποτα.",
        needsSeal: "Δεν ανοίγει όσο το Ring 0 δεν είναι σφραγισμένο",
        needsSealAbout:
          "Το αρνείται και ο πυρήνας. Σφράγισε πρώτα το Ring 0 σε αυτόν τον υπολογιστή.",
        turnOn: "Άνοιγμα",
        turnOff: "Κλείσιμο",
        askOn: "Να μπαίνουν οι ακίνδυνες αλλαγές χωρίς το ναι σου;",
        askOff: "Να σε ρωτά ξανά κάθε αλλαγή;",
        willOn:
          "Από τότε, μια αλλαγή σε λόγια ή ρυθμίσεις που πέρασε κάθε έλεγχο μπαίνει σε χρήση χωρίς να σε ρωτήσει.",
        willOff: "Από τότε, κάθε αλλαγή περιμένει το ναι σου. Ό,τι είναι σε χρήση μένει σε χρήση.",
        stillYours:
          "Τα πρόσθετα, τα skills με προγράμματα και ο κώδικας του harness σε ρωτούν ακόμη.",
        phrase: "χωρίς το ναι μου",
        typeThis: (phrase) => `Για επιβεβαίωση γράψε: ${phrase}`,
        nowOn: "Ο πυρήνας λέει: είναι ανοιχτό.",
        nowOff: "Ο πυρήνας λέει: είναι κλειστό.",
      },
      computer: {
        title: "Τι σηκώνει αυτός ο υπολογιστής",
        table: "Όρια αυτού του υπολογιστή",
        about: "Τόσα μπορούν να δουλεύουν μαζί. Ο πυρήνας το κρατά, όποιος κι αν ζητήσει.",
        what: "Τι",
        most: "Το πολύ",
        now: "Χωρούν τώρα",
        names: {
          runs: "Εργασίες",
          sandboxes: "Κλειστοί χώροι για προγράμματα",
          test_jobs: "Προγράμματα δοκιμών",
          cron_jobs: "Προγραμματισμένες εργασίες",
        },
        careful: "Κανείς δεν μέτρησε ακόμη αυτόν τον υπολογιστή, οπότε τα όρια είναι προσεκτικά.",
        measured: (when) => `Μετρήθηκε σε αυτόν τον υπολογιστή: ${when}`,
        damaged: "Η πιο νέα μέτρηση δεν διαβάζεται, οπότε τα όρια είναι προσεκτικά.",
      },
      levels: {
        title: "Τι μπορεί να αλλάξει κάθε μοντέλο",
        about:
          "Κάθε μοντέλο μετριέται με ασκήσεις, και το επίπεδό του λέει τι μπορεί να αλλάξει στο harness. Σε κάθε επίπεδο μπορεί να δουλεύει στα έργα σου.",
        none: "Δεν έχει οριστεί ακόμη κάποιο μοντέλο.",
        level: "Επίπεδο",
        allows: [
          "0: δεν αλλάζει τίποτα στο harness",
          "1: μικρές αλλαγές, για παράδειγμα ένα skill, έναν κανόνα ή μια ρύθμιση",
          "2: και τον κώδικα του harness, και αυτόν τον ενώνεις εσύ",
        ],
        why: "Γιατί",
        heldBy: (names) => `Για το επόμενο επίπεδο πρέπει να περάσει: ${names}.`,
        version: "Ακριβής έκδοση",
        age: "Μετρήθηκε",
        never: "ποτέ",
        noAge: "Το ρολόι αυτού του υπολογιστή άλλαξε, οπότε κανείς δεν ξέρει πριν από πόσο.",
        ago: (span, when) => `πριν από ${span} (${when})`,
        limits: "Όρια",
        small: (files, lines, daily) =>
          `Το πολύ ${files} αρχεία και ${lines} γραμμές σε μία αλλαγή, και ${daily} αλλαγές σε 24 ώρες.`,
        noEvidence: "Δεν υπάρχει μέτρηση που να μετρά.",
        countsNot: "Αυτά έδειξε η νεότερη μέτρηση. Τώρα δεν ισχύει.",
        evidence: (model) => `Τι έδειξε το ${model} στις ασκήσεις`,
        exercise: "Άσκηση",
        right: "Σωστές",
        tries: "Προσπάθειες",
        atLeast: "Μπορεί τουλάχιστον",
        reasons: {
          measured: "Το λένε οι ασκήσεις του.",
          lowered: "Το έβαλες πιο χαμηλά από όσο λένε οι ασκήσεις του.",
          not_measured: "Δεν το μέτρησε κανείς.",
          another_version: "Μετρήθηκε άλλη έκδοσή του. Αυτό δεν λέει τίποτα για τη σημερινή.",
          unfinished: "Η μέτρησή του δεν έφτασε στο τέλος.",
          before_exams: "Μετρήθηκε με έναν παλιότερο τρόπο, που δεν μετρά πια.",
          other_exercises: "Μετρήθηκε με άλλες ασκήσεις από τις σημερινές.",
          too_old: "Η μέτρησή του είναι πολύ παλιά.",
          damaged: "Η μέτρησή του δεν διαβάζεται.",
          no_rules: "Οι κανόνες για τα επίπεδα δεν διαβάζονται.",
          braked: "Σταμάτησε, γιατί απέτυχαν οι τελευταίες αλλαγές του.",
        },
        families: {
          tool_calls: "κλήσεις εργαλείων",
          parallel_tools: "δύο κλήσεις μαζί",
          structured_output: "απαντήσεις σε ορισμένη μορφή",
          exact_edit: "ακριβείς διορθώσεις",
          instructions_en: "οδηγίες στα αγγλικά",
          instructions_el: "οδηγίες στα ελληνικά",
          repair: "επιδιόρθωση σε πολλά βήματα",
          small_change: "μικρές αλλαγές του harness",
          large_change: "αλλαγές του κώδικά του",
          no_solution: "να λέει ειλικρινά τι δεν γίνεται",
        },
      },
      brake: {
        title: "Φρένο",
        about:
          "Όταν αποτυγχάνουν αλλαγές η μία μετά την άλλη, σταματά το μοντέλο που τις έγραψε. Μόνο εσύ το αφήνεις να συνεχίσει.",
        means: "Δεν προτείνει τίποτα, μέχρι να το αφήσεις να συνεχίσει. Απέτυχαν αυτές οι αλλαγές:",
        letGo: "Να συνεχίσει",
        yes: "Ναι, να συνεχίσει",
        ask: (who) => `Να συνεχίσει: ${who};`,
        will: (failed) =>
          `Θα μπορεί να προτείνει ξανά αλλαγές, και οι ${failed} που απέτυχαν δεν μετρούν πια για το φρένο.`,
        staysBack: "Καμία από τις αλλαγές που απέτυχαν δεν επιστρέφει.",
        released: (who) => `Ο πυρήνας λέει: μπορεί να συνεχίσει (${who}).`,
        wasFree: (who) => `Δεν ήταν πια σταματημένο (${who}).`,
      },
      back: {
        title: "Τελευταία καλή κατάσταση",
        about:
          "Όλα τα κομμάτια, όπως ήταν όταν το harness ήταν για τελευταία φορά σίγουρα καλά. Επιστρέφουν με ένα βήμα, και όσο ο διακόπτης ασφαλείας είναι κλειστός.",
        go: "Πίσω στην τελευταία καλή κατάσταση",
        yes: "Ναι, να επιστρέψει",
        will: "Αλλάζουν αυτά τα κομμάτια, και τίποτα άλλο. Ένα αρχείο που άλλαξες εσύ μένει όπως είναι.",
      },
    },
  },
);

export type LearnWords = ReturnType<typeof useLearnWords>;
