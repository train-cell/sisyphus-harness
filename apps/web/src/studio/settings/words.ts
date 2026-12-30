import { wordsOf } from "../../words/index.ts";

/** The words of the settings pages. The Greek table has exactly the members of the English one. A setting says what it does, what its default is, what it costs and how it is taken back. */
export const useSettingsWords = wordsOf(
  {
    common: {
      saved: "Saved",
      changed:
        "Something else changed this after you looked at it. The page shows how it is now. Look at it, and choose again.",
      refused: "This was not saved.",
      notMeasured: "Not measured yet",
      reading: "Still reading…",
      notRead: "Could not be read",
      notSet: "Not set",
      notOnServer: "Not on the server yet",
      defaultLabel: "Default",
      costLabel: "Cost",
      backLabel: "How to take it back",
      noProject: "No project is open here. Start this page inside a project to see its settings.",
      none: "Nothing yet",
    },
    overview: {
      title: "Settings",
      about:
        "What the harness is allowed to do on this computer, what waits for you, and what is missing. Each setting says what it does, its default, what it costs and how to take it back.",
      on: "What is on",
      evolution: {
        label: "Evolution",
        about: "The harness may try changes of itself, and keep those that pass the checks.",
        defaultText: "Off. A missing or broken settings file counts as off.",
        cost: "Not measured yet",
        back: "Switch it off again here.",
      },
      growth: {
        label: "Growth",
        about: "The harness may grow new parts of itself, and keep those that pass the checks.",
        defaultText: "Off. A missing or broken settings file counts as off.",
        cost: "Not measured yet",
        back: "Switch it off again here.",
      },
      promote: {
        label: "Automatic promotion",
        about:
          "The harness may accept its own changes without you, and only while its core is sealed.",
        defaultText: "Off. Only you can switch it on, at this computer.",
        cost: "Nothing is spent by the switch itself",
        back: "Switch it off again here.",
      },
      away: {
        title: "Away mode",
        about:
          "While it is on, only the work that you named goes on without you, within the budget that you gave. This page only shows it.",
        off: "Off",
        on: "On",
        since: "Since",
        until: "Until",
        reason: "Reason",
        endedBy: "Ended by",
        ends: { time: "the time", battery: "the battery", person: "you" },
        mayRun: "What may run while you are away",
        works: { cron: "Scheduled jobs", trials: "Tests of its own changes" } as Readonly<
          Record<string, string>
        >,
        nothing: "Nothing",
        budget: "Budget",
        noBudget: "No budget of its own",
      },
      waits: "What waits for you",
      waitsLink: (n: number, isMore: boolean) =>
        isMore
          ? `More than ${n} notes wait for your yes`
          : n === 1
            ? "1 note waits for your yes"
            : `${n} notes wait for your yes`,
      waitsNone: "No note of the memory waits for your yes.",
      missing: "What is missing",
      ready: "The harness is ready to work.",
      notReady: "The harness is not ready. Each line below says what is missing and what to do.",
      missingNone: "This server has every part of the page.",
      unavailable: (what: string) => `${what} is not on the server yet.`,
      pairing: "Pairing a phone",
      noPairing:
        "A phone comes in over the home network, and this server has no address there. Stop it and start it like this, with the address of this computer and a certificate for it:",
      other: "A part of this page",
      details: "Every check of the doctor",
    },
    models: {
      title: "Models and keys",
      about:
        "The models the harness may call, the one it uses by default, and the keys that let it call them. A key is written here and never shown again: this page says only that one exists.",
      models: "Models",
      table: "Every model and its profile",
      model: "Model",
      provider: "Provider",
      context: "Context window",
      maxOut: "Most output",
      picture: "One picture (tokens)",
      noPictures: "Gets none",
      efforts: "Levels of effort",
      noEffort: "Is told none",
      priced: "Priced",
      profile: "Profile",
      evidence: "Proof",
      yes: "Yes",
      no: "No",
      profileNote:
        "A profile says how the harness works best with a model, and it comes from measuring the model. A measurement sends real requests, so with a paid model it costs money. Type this in the terminal to measure one:",
      alsoCalled: (names: string) => `Also called ${names}`,
      nameWaits: (name: string, model: string) =>
        `The name ${name} waits for ${model}, which is not here any more`,
      namesBroken: "The second names cannot be read",
      namesAbout:
        "A model can have a second name that is shorter to type. You give it one in the terminal:",
      defaultChoose: "Default model",
      defaultAbout: "The default is used when a run does not name a model.",
      defaultNow: (model: string) => `Now: ${model}`,
      noDefault: "None is chosen yet, so a run has to name its model.",
      defaultNew: "New default model",
      noModels: "No provider has a model yet.",
      makeDefault: "Make it the default",
      makeDefaultAbout: (model: string) =>
        `Runs that do not name a model will use ${model}. The change is saved on this computer and takes effect for the next run.`,
      keys: "Keys",
      keySet: "a key is set",
      keyUnset: "no key is set",
      noKeyName: "this provider needs no key.",
      keyValue: "Key value",
      keyValueHint: "It is saved and never shown again.",
      keyWrite: "Save the key",
      keyRemove: "Remove the key",
      keyRemoveAbout:
        "The key is removed from this computer. The provider cannot be used until you write a new one.",
      keyRemoveOne:
        "The key is removed from this computer. The runs go on with the other keys of this provider.",
      severalKeys: (provider: string, count: number) =>
        `${provider} has ${count} keys. The first one that is stored and at no limit is used, in this order. The list is changed in config/models.json.`,
      keyRemoved: "The key is removed",
      keyWritten: "The key is saved",
      noProviders: "No provider is set up yet.",
      noProvidersAbout:
        "Models are added to the models file at this computer. Until one is there, no run can call a model.",
      search: "Look for models",
    },
    logs: {
      title: "Logs",
      about:
        "What each run has left behind: when it ended, how long it took and how many of its steps failed. The text of a run is never kept here.",
      numbers: "Numbers",
      listed: "Traces shown",
      failedCount: "With a failed step, among those shown",
      slowest: "Slowest of those shown",
      more: "Show more",
      moreTitle: "Older ones",
      moreAbout: "There are more traces than these. The numbers count only the ones shown.",
      none: "No trace yet. A step leaves one only while the hooks are on, and they are off in a new profile.",
      noneWithError: "No shown trace has a failed step.",
      onlyErrors: "Only those with a failed step",
      metrics: "Metrics",
      list: "Recent traces",
      steps: (n: string) => (n === "1" ? "1 step" : `${n} steps`),
      failed: (n: string) => (n === "1" ? "1 step failed" : `${n} steps failed`),
      fine: "No failed step",
      moreFailed: "The server did not answer. The rows above stay, and they may be old. Try again.",
    },
    privacy: {
      title: "Privacy",
      about:
        "What may send something out of this computer, as the server says it. A fresh profile sends nothing on its own. The switches are changed on the overview page; this page only shows them.",
      allowed: "Allowed",
      notAllowed: "Not allowed",
      switches: {
        title: "Switches",
        about:
          "Three switches that decide what the harness may change in itself. None of them lets anything leave this computer: the table below lists what can.",
        evolution: "Evolution",
        growth: "Growth",
        promote: "Automatic promotion",
        change: "Change them on the overview",
      },
      providers: {
        title: "Model providers",
        about:
          "The address that each model is asked at. The key is named here, and its value is never shown.",
        none: "No model provider is set up yet.",
        address: "Address",
        dialect: "Dialect",
        key: "Key",
        noKey: "No key is needed",
        keySet: (name: string) => `Set, in ${name}`,
        keyNotSet: (name: string) => `Not set yet: ${name}`,
      },
      tools: {
        title: "Tool servers",
        about:
          "A program that runs on this computer, or a web address that the harness sends requests to.",
        none: "No tool server is set up.",
        kind: "What it is",
        kinds: {
          stdio: "A program on this computer",
          http: "A web address",
        } as Readonly<Record<string, string>>,
        runs: "Runs or reaches",
      },
      network: {
        title: "What may use the network",
        about:
          "Each part of the harness that can connect to an address or lets somebody in: what it sends, and how to switch it off. A part that is not in this list does not connect. The harness looks for no updates and sends no report of a mistake.",
        onNow: "On now",
        yes: "Yes",
        no: "No",
        noneOut: "Nothing is on now that could send something out of this computer.",
        someOut: (names: string) =>
          `On now, and it can send something out of this computer: ${names}.`,
        columns: {
          reaches: "Connects to",
          sends: "What it sends",
          fresh: "In a new profile",
          off: "How to switch it off",
          setting: "Setting",
        },
        reach: {
          provider: "The address of a model provider",
          tool_server: "The address of the tool server",
          collector: "The collector that you have set",
          anywhere: "Wherever that program wants",
          feeds: "Public lists of releases",
          allowed_hosts: "Only the hosts that you allow in a run",
          stored_computers: "Only the computers that you have stored as a place",
          repository: "Only the address of the repository that you name",
          home_network: "Phones in your home network come to it",
          this_computer: "This computer only",
        },
        defaults: {
          off: "Off",
          when_asked: "Only when you ask",
          by_setting: "Off, until you set it up",
          by_command: "Only while its command runs",
          tests_only: "Only in tests",
        },
        collector: {
          isSet: "Address set",
          none: "None",
          broken: "The file is there, but it has no address that counts. Nothing can go.",
          eachTime: "Only when you say yes to one run in the terminal",
        },
        cannotBeOff: "Nothing to switch off: nothing turns it on.",
        rows: {
          model_provider: {
            title: "Model providers",
            sends:
              "What a run says: your words, parts of your files and the results of its tools, with the key of the provider.",
            off: "Take the provider out of the models file, or use only a model that runs on this computer.",
          },
          tool_servers: {
            title: "Tool servers at a web address",
            sends:
              "What a run gives to a tool of that server. The run asks you before the first use.",
            off: "Take the server out on the page of the tool servers.",
          },
          tool_server_sign_in: {
            title: "Sign-in at a tool server",
            sends:
              "The name of this program and the rights that you want there, after your yes. You sign in on a page of your browser, and its answer comes back to this computer. The kernel renews the token later.",
            off: "Do not run the command. What it has kept goes with `mcp signout`.",
          },
          tool_programs: {
            title: "Tool servers that are a program",
            sends:
              "The harness sends nothing out here. But such a program is made by somebody else and works like any program of yours: the harness does not hold it back.",
            off: "Take the server out on the page of the tool servers.",
          },
          plugin_address: {
            title: "Plugins from an address",
            sends:
              "The address that you name, to its own server, after your yes. Git on this computer asks for it without your settings and passwords. With an address of ssh your agent answers for you. `plugin updates` and `plugin update` ask there again, and only when you call them.",
            off: "Do not run the command. What has come stays until you take the plugin out.",
          },
          model_facts: {
            title: "Questions about a local model",
            sends: "The name of the model, to its server on this computer. No text of yours.",
            off: "Take the provider out of the models file.",
          },
          local_model_probe: {
            title: "Search for local model servers",
            sends: "A request for the list of models. No text of yours.",
            off: "Empty the list of ports in the models file.",
          },
          memory_embedding: {
            title: "Search by meaning",
            sends:
              "The texts of your notes and your question, to a server on this computer. An address of another computer is refused.",
            off: "It is off as long as nobody starts the memory with such an address.",
          },
          speech_server: {
            title: "Speech to text",
            sends:
              "The recording of your voice, to a server on this computer. An address of another computer is refused.",
            off: "Take the server out of the voice file.",
          },
          trace_export: {
            title: "Steps of a run for your own collector (OTLP)",
            sends:
              "Only numbers, times and hashes of one run, and only after your yes to that run in the terminal. No text of yours and no name of a file. A key goes along only when you have named one for this collector.",
            off: "Take the address out of the telemetry file.",
          },
          whatsapp: {
            title: "WhatsApp",
            sends:
              "The answers and the questions of the harness in your own chat, and what you write or say there. They go through a program that somebody else has made, and through WhatsApp.",
            off: "Turn the switch off, and stop the lasting program.",
          },
          radar_feeds: {
            title: "Radar of releases",
            sends: "A plain request for each public list. No text of yours.",
            off: "Turn the switch off.",
          },
          browser: {
            title: "Browser of a run",
            sends:
              "What a page asks for, to the hosts that you have allowed in that run and to nobody else. It has no cookies and no sign-in of yours, but an address that a model writes can have words of the run in it.",
            off: "Turn the switch off.",
          },
          web_pages: {
            title: "Web pages as text, and search",
            sends:
              "The address of a page, to the hosts that you have allowed in that run and to nobody else. It has no cookies and no sign-in of yours, but an address that a model writes can have words of the run in it. The words of a search go only to the service that you have written down yourself.",
            off: "Turn the switch off.",
          },
          other_computers: {
            title: "Commands on another computer",
            sends:
              "The words of a command and the settings that you have named for that computer, encrypted. To find it, your computer asks a DNS server for its address, and that server sees its name. You are asked before each command. What the command does there is held back by nothing of ours.",
            off: "Turn the switch off, or remove the place.",
          },
          home_network: {
            title: "Your phone, over the home network",
            sends:
              "The pages for phones, encrypted, to a phone that you have paired. It can look. Once you allow it to act for you, it can also answer questions, send messages and pictures, speak, and switch away mode.",
            off: "Start this page without --home-lan.",
          },
          studio_page: {
            title: "This page",
            sends:
              "The page speaks with its server on this computer only, and loads nothing from outside.",
            off: "Stop the web command.",
          },
          local_api: {
            title: "Door for other programs on this computer",
            sends: "The answers of a run, to a program that has a token of yours.",
            off: "Turn the switch off.",
          },
          webhooks: {
            title: "Signed messages that come in (webhooks)",
            sends: "Only whether the message was taken. It can start a job that waits for it.",
            off: "Turn the switch off.",
          },
          sandbox_bridge: {
            title: "Door of the sandbox",
            sends:
              "Nothing today: no command of a run has a way to the network, and nothing opens this door.",
            off: "",
          },
          test_tools: {
            title: "Tools for the tests of the harness",
            sends: "Nothing of yours: only the tests use them.",
            off: "",
          },
        } as Readonly<
          Record<string, { readonly title: string; readonly sends: string; readonly off: string }>
        >,
      },
      eight: {
        title: "Eight things that are off in a new profile",
        about: "The harness promises these eight. Here is where each one stands today.",
        states: {
          built: "Off, until you switch it on",
          notBuilt: "Does not exist, so it cannot run",
        },
        items: [
          { name: "Analytics: counting what you do, for somebody else", state: "notBuilt" },
          { name: "Diagnosis by somebody else: reports of mistakes", state: "notBuilt" },
          {
            name: "Another model when the first one does not answer: only the ones you have listed for it",
            state: "built",
          },
          { name: "Messages through a messenger (WhatsApp)", state: "built" },
          { name: "Work in the background: the switches of evolution and growth", state: "built" },
          { name: "Automatic promotion", state: "built" },
          { name: "Uploads to a public registry", state: "notBuilt" },
          { name: "Use from a phone in your home network", state: "built" },
        ] as readonly { readonly name: string; readonly state: "built" | "notBuilt" }[],
      },
    },
    limits: {
      title: "Limits",
      about:
        "How much may work at once on this computer, and how much you allow to be spent. The harness never goes over what the computer can hold.",
      atOnce: {
        title: "At once",
        about: "How many at the most, and how many there is room for now.",
        measured: "Measured on this computer with this version.",
        careful: "Not measured with this version. Until it is, the numbers stay low.",
        kinds: {
          runs: "Runs",
          sandboxes: "Sandboxes",
          test_jobs: "Heavy programs, such as tests",
          cron_jobs: "Scheduled jobs",
        },
        kept: (kept: string, now: string) => `up to ${kept}, room for ${now} now`,
        damaged:
          "The last measurement cannot be read. Until there is a new one, the numbers stay low.",
      },
      computer: {
        title: "This computer",
        about: "Free space and the last measurement.",
        free: "Free space",
        measured: "Last measured",
        notKnown: "Not known",
        never: "Never measured",
      },
      measure: {
        title: "Measure again",
        about: "The measurement runs on this computer, from the terminal. It takes a little while.",
      },
      away: {
        title: "Away mode",
        about: "The most that away mode may spend while it is on.",
        cost: "Money",
        tokens: "Tokens",
        notSet: "No limit of its own",
      },
      budget: {
        title: "How much you allow to be spent",
        about:
          "Your limits in tokens and in money, as the file config/limits.json says them. Beside them: what is used, what the runs that work now hold, and what is left.",
        inFile: "From your file",
        byDefault: "Default",
        noLimit: "No limit",
        notMeasured: "Not measured",
        notCounted: "What is left is not shown here: a turn is counted while it runs.",
        unknownPrice: (n: string) =>
          `Calls without a known price: ${n}. Their money is missing from the sums.`,
        tokens: (n: string) => `${n} tokens`,
        head: { limit: "Limit", used: "Used", held: "Held by runs", left: "Left" },
        scopes: {
          turn: "Per turn",
          day: "Today",
          month: "This month",
          provider: (name: string) => `Provider ${name}, today`,
          other: "Every other provider, today",
        },
        none: "You have written no limit yet, so nothing that costs money is allowed.",
        unreadable:
          "The file of the limits cannot be read. Until it is repaired, no call is allowed.",
        fix: "Repair the line that is wrong, or write the file again. The change counts at once.",
        file: "The file",
        fileAbout:
          "The limits are written in config/limits.json, in the folder of the harness. It is read again for each call, so a change counts at once.",
        example:
          "For example: at most 2 dollars a day, and at most 100,000 tokens for one provider.",
        trials: {
          title: "Trials of changes",
          names: {
            max_per_cluster: "At most for the same subject",
            cooldown_hours: "Hours to wait between two",
            max_per_day: "At most in a day",
            max_days: "At most days for each",
          } as Readonly<Record<string, string>>,
        },
      },
    },
    files: {
      title: "Files",
      about:
        "What the harness keeps in its own folder, how large it is, and what you may delete by hand. This page changes and deletes nothing. The count takes two seconds at the most, and a size that is not complete says so.",
      harness: {
        title: "The harness",
        about: "What is kept in the home of the harness, outside the project.",
        may: {
          never: "Do not delete",
          older: "You may delete the older copies, never the newest",
          stopped: "You may delete it while the harness is stopped",
        },
        missing: "Not here yet",
        counted: (size: string, files: string) => `${size}, ${files}`,
        partly: (size: string, files: string) => `At least ${size}, ${files}`,
        late: "Not counted in time",
        filesOf: (n: number) => (n === 1 ? "1 file" : `${n} files`),
        partial:
          "The count stopped before its end, so a size with “at least” is not the whole folder.",
        others: "Also in this folder, and not known to this page. Leave it as it is:",
        backup: {
          title: "Newest copy of the ledger",
          none: "There is no copy of the ledger yet.",
          about:
            "The harness makes a copy before it changes the form of the ledger. Keep the newest one: it is the way back when the ledger is broken.",
          taken: (time: string) => `Made ${time}`,
        },
        rows: {
          config:
            "Your settings: the models, the limits, the switches and your rules. Change them on their own pages.",
          persona: "How the AI talks to you. Change it on the page of the persona.",
          persona_before: "The persona before its last change. With it you can go back.",
          memory: "What the harness remembers of your work. Change it on the memory page.",
          skills: "Your own skills, for every project.",
          instructions: "Your own instructions, for every project.",
          commands: "Your own commands, for every project.",
          hooks: "Your own programs that run around a step.",
          profiles: "What the harness knows about each model, one file for each.",
          store:
            "Files that the runs have kept, and every learned part of the harness with its older versions.",
          live_hooks:
            "Copies of the hooks that the harness learned, for running them. It writes them again when it needs them.",
          live_blueprints:
            "Copies of the ready-made jobs that the harness learned. It writes them again when it needs them.",
          candidates: "Changes of the harness that are being checked.",
          secrets: "Your keys, encrypted.",
          evals: "The tests with which the harness checks its own changes.",
          ledger:
            "The ledger: the record of every run, with its cost, its changes and your answers. Never change it by hand.",
          backups: "Copies of the ledger, made before its form changed.",
          run: "What the harness needs while it works, and the own folders of the tool servers.",
          logs: "What the programs of the harness wrote down for finding mistakes.",
          recordings:
            "Steps that you let the harness record to learn from them. It removes them after 24 hours at the latest.",
          scratch:
            "Copies of project files while a command works. The next run removes what is left over.",
          cache: "Only what the harness can make again, for example to start faster.",
          voice_tmp: "Sound of the voice, for a moment. The harness removes it itself.",
        } as Readonly<Record<string, string>>,
      },
      project: {
        title: "The project",
        about:
          "The folders and files of this project are on their own page, where you can open a folder and go back up.",
        open: "Open the project tree",
      },
    },
    context: {
      title: "Context and tokenizer",
      about:
        "How much text each model can hold, when a long conversation is made shorter, and how exactly tokens are counted. This page changes none of it.",
      defaultTitle: "The default for every model",
      defaultAbout: "Used by every model that has no setting of its own.",
      shortenedAt: "Shortened at",
      learned: "Room for learned rules",
      order: "Which setting counts first",
      orderText:
        "The owner's setting, then the project's, then what the harness has learned, then what is stored, then this default.",
      modelsTitle: "Models",
      modelsAbout:
        "Each model with its window, its output limit and the setting that counts for it.",
      noModels: "No model is set up yet, so there is no window to show.",
      window: "Window",
      output: "Output limit",
      rule: "Setting that counts",
      rules: {
        owner: "Your setting",
        project: "This project's setting",
        learned: "Learned by the harness",
        stored: "Stored profile",
        default: "The default",
      },
      exact: "How exact the count is",
      estimated: "Estimated, not measured yet",
      measured: (off: string) => `Measured: off by about ${off} on average`,
      nearlyExact: "Measured: off by less than 1% on average",
      tokenizerTitle: "Tokenizer",
      tokenizerAbout: "How the tokens are counted for each model.",
      tokenizerNone: "There is no tokenizer yet.",
      anyModel: "Any model",
      methods: {
        exact: "Counted exactly, with the tokenizer of the model.",
        estimated: "Estimated. The count takes a little more, never less.",
      },
      measureTitle: "Measuring again",
      measureAbout:
        "Compares the count of each model with what its provider has said about your requests until now. No provider is asked, and it costs nothing.",
      measure: "Measure now",
      measuring: (at: string, of: string, model: string) => `Measuring ${at} of ${of}: ${model}`,
      measureDone: "Measured. The newest numbers are below.",
      measureList: "What was measured",
      drift: {
        counted: "Counted",
        learned: "Learned",
        use: "In use",
        worth: "Would it have helped",
        exactly: "With the tokenizer file of the model.",
        fromLetters: "From the letters alone.",
        fromLettersWrong: (percent: string) =>
          `From the letters alone, wrong by ${percent} on average.`,
        fromPairs: "From the letters, corrected by what the provider has counted before.",
        requests: (count: string) => `Requests until now: ${count}.`,
        wouldBe: (percent: string, margin: string) =>
          `With what they show, the count is wrong by ${percent} on average, and the limit lies ${margin} above it.`,
        yes: "Yes.",
        why: {
          exact: "Not needed: the tokenizer file of the model is here.",
          too_few: "No: too few requests yet. It takes at least 40.",
          too_soon: "No: all requests are of a few days. It takes 8 days, or 200 requests.",
          disagree: "No: the numbers of the provider contradict each other.",
          not_better: "No: on requests that it had not seen, it was not good enough.",
          above_bound: "No: a request had more tokens than the new limit.",
          drifted:
            "No: the model counts in another way than before, so the plain count is used again.",
          refused: "No: the provider refused a request that would have had room.",
          switched_off: "No: it is switched off.",
        },
        never: "In the last 30 days the plain count was never in the way.",
        times: (count: number) =>
          count === 1
            ? "Once in the last 30 days the plain count was in the way."
            : `${count} times in the last 30 days the plain count was in the way.`,
        parts: (nearFull: string, refused: string, tooEarly: string) =>
          `Wrong by more than 10% near the end of the window: ${nearFull}. Refused as too long: ${refused}. Conversation shortened too early: ${tooEarly}.`,
        switchOn: "This line in the terminal switches it on:",
      },
      tokens: (count: string) => `${count} tokens`,
    },
    permissions: {
      title: "Rules and folders",
      about:
        "What you have allowed or refused for good. It counts from one task to the next until you take it back. Here you can answer for this folder, and the rest is only shown. What a rule allows still runs in the sandbox.",
      rules: "Your permission rules",
      noRules:
        "You have none, so the rules of the program count. At a question about a command you can say yes to all commands like it, and then its rule stands here.",
      decisions: { allow: "Allowed", ask: "You are asked", deny: "Refused" } as Readonly<
        Record<string, string>
      >,
      saidOn: (day: string) => `You said yes to it at a question, on ${day}.`,
      byHand: "You have written this rule yourself, in config/rules.toml. Change it there.",
      takeBack: "This line in a terminal takes it back:",
      folders: "What your project folders may start",
      noFolders:
        "You were not asked about any folder yet. It happens before the first task that would start the tests of a folder without a question.",
      answers: { yes: "Yes, as it was then", no: "No: tasks work without them" },
      tests: "Tests",
      server: (name: string) => `Server ${name}`,
      changed: "It is another one since. You are asked again",
    },
    hooks: {
      title: "Hooks",
      about:
        "Small programs that look at each step of a run. A security hook can stop a step. A hook runs only when you have approved it. This page only shows them.",
      switchTitle: "The switch",
      switch: "Hooks are",
      on: "On",
      off: "Off",
      defaultText: "Off. No hook runs until you switch them on.",
      cost: "Each hook adds the time of its program to each of its steps. Not measured yet.",
      back: "You switch them on and off in the terminal.",
      list: "Hooks here",
      none: "No hook is here yet.",
      states: {
        off: "Not approved, so it does not run",
        ready: "Approved. It runs while the hooks are on",
        blocked: "Approved before, and stopped now",
        broken: "Broken. It cannot be approved",
      } as Readonly<Record<string, string>>,
      runsAt: "Runs at",
      kind: "What it is",
      security: "A security check: it can stop a step",
      notSecurity: "A check of the work",
      approve: "To read it and approve it, type this in the terminal:",
      approveAgain: "Look at it again. To approve it as it is now, type this in the terminal:",
      problem: "What is wrong",
      lately: "What it said lately",
      latelyOf: (name: string) => `What ${name} said lately`,
      latelyNone: "It has not run lately.",
      decided: {
        allow: "Let it go on.",
        log: "Only noted it.",
        modify: "Changed the step.",
        ask: "Wanted you to be asked.",
        deny: "Stopped it.",
      },
      ends: {
        ok: "Ran.",
        timeout: "Did not answer in time.",
        crash: "Broke off without an answer.",
        invalid: "Its answer does not count.",
      },
      stopped: "So the step was stopped.",
      notKept: "Its words are not kept any more.",
      inRun: "The run of",
      startsNone: "This page starts no hook.",
    },
    skills: {
      title: "Skills",
      about:
        "A skill is a text of instructions for one kind of work. The model reads it only when it needs it. Here you keep a skill or put it away.",
      inUse: "Skills in use",
      away: "Put away",
      awayAbout: "The AI does not read these. You can bring any of them back here.",
      none: "No skill is here yet.",
      keep: "Keep",
      letGo: "Let go",
      putAway: "Put away",
      bringBack: "Bring back",
      keepYes: "Keep the skill",
      letGoYes: "Let go of the skill",
      putAwayYes: "Put the skill away",
      bringBackYes: "Bring the skill back",
      keepTitle: (name: string) => `Keep ${name}?`,
      letGoTitle: (name: string) => `Let go of ${name}?`,
      putAwayTitle: (name: string) => `Put away ${name}?`,
      bringBackTitle: (name: string) => `Bring back ${name}?`,
      keepAbout: "It stays in use, and the harness does not put it away on its own.",
      letGoAbout: "When it is not used for a long time, the harness may put it away.",
      putAwayAbout:
        "The AI stops reading it from the next run. Its file stays where it is, and you can bring it back here.",
      bringBackAbout: "The AI reads it again from the next run.",
      putAwayDone: (name: string) => `${name} is put away.`,
      bringBackDone: (name: string) => `${name} is in use again.`,
      kept: "Kept",
      madeBy: "Where it comes from",
      state: "State",
      asksFor: "Asks for",
      nothingAsked: "Nothing",
      onlyByName: "Only when you name it",
      used: "Use",
      notCounted: "Not counted",
      neverUsed: "Never used",
      lastUsed: (at: string, times: number) =>
        `Last ${at}, ${times === 1 ? "once" : `${times} times`} in all`,
      countsAbout:
        "Whether a skill is used is not counted now, because the harness does not look at tasks that have ended. To count from now on:",
      sources: {
        installed: "Installed by you",
        "built-in": "Built in",
        project: "From this project",
      } as Readonly<Record<string, string>>,
      states: {
        new: "New, no review has seen it",
        active: "In use",
        stale: "Not used for a while",
        archived: "Put away",
      } as Readonly<Record<string, string>>,
      listing: {
        title: "What the AI reads of them",
        about:
          "The short list of skills that goes into each prompt. The rest is read only when a run asks for one.",
        size: "Size in the prompt",
        estimated: (tokens: string) => `${tokens} tokens, estimated`,
        counted: (tokens: string, withProfile: string) =>
          `${tokens} tokens, counted with ${withProfile}`,
        left: "Did not fit",
      },
      problems: {
        title: "Folders that are not a skill",
        about: "The harness found these folders and could not use them. The AI does not see them.",
      },
      review: "Review",
      reviewAbout: "The changes that wait for your yes are on the page Review.",
      nothingRuns: "Nothing runs from this page.",
    },
    profiles: {
      title: "Profiles",
      about:
        "A profile says how the harness works best with a model. A measurement writes it. It counts as verified only when a run has proved it.",
      model: "Model",
      status: "Status",
      evidence: "Proof",
      age: "Written",
      noEvidence: "No proof yet",
      unverified: "Not verified",
      verified: "Verified",
      retired: "No longer used",
      tools: "Tools it always sees",
      none: "No profile yet",
      noneAbout:
        "A profile is written when you measure a model. Until then, the model works with careful settings.",
      notWhole: "Not every profile could be read. These are the ones that came.",
    },
    diagnosis: {
      title: "Diagnosis",
      about:
        "What this computer has and what it lacks for the work of the harness. The diagnosis changes nothing, sends no key and starts no model.",
      ready: "The harness is ready to work.",
      notReady: "The harness is not ready. Each check below that is not OK says what is missing.",
      answered: (time: string) => `Answered at ${time}`,
      old: (time: string) =>
        `This answer is from ${time}, so it may be out of date. Read it again for what is true now.`,
      again: "Read again",
      checks: "Checks",
      next: "Next step",
      states: { ok: "OK", limited: "Limited", missing: "Missing" },
      names: {
        node: "Node.js",
        git: "Git",
        kernel: "Kernel",
        sandbox: "Sandbox",
        programs: "Programs",
        home: "App folder",
        space: "Free space",
        measured: "Room for work",
        switches: "Learning",
        own_parts: "Its own parts",
        code: "Language servers",
        servers: "Tool servers",
        network: "Network",
        tokens: "Count of tokens",
        models: "Models",
        ability: "Its changes here",
        keys: "Keys",
      } as Readonly<Record<string, string>>,
      // The sentences of the doctor are English, so the English page has no words of its own for them.
      sentences: {} as Readonly<Partial<Record<string, string>>>,
      failed: "This check did not finish.",
      failedNext: "Read the message.",
    },
    jobs: {
      title: "Scheduled jobs",
      about:
        "A job is work with a time: it says something, or it works on a task, at the moments that you give it. Here you see each job, pause it or ask for one run. A new one is saved only after you have seen its next moments and said yes.",
      noScheduler: {
        title: "Nothing starts by itself now",
        about:
          "The lasting program does not run, and it is what starts the jobs at their times. What you save here is kept. Start it in the terminal:",
      },
      runsLine:
        "Background runs are a different thing: each run has its own page, and the last run of a job links to it.",
      none: "No scheduled job yet.",
      listTitle: "Jobs",
      states: {
        active: "Active",
        paused: "Paused",
        over: "Over",
        unreadable: "This job cannot be read",
      },
      clock: (zone: string) => `on the clock of ${zone}`,
      more: "Show more jobs",
      due: (since: string) => `Due since ${since}, and not started yet.`,
      next: "Next moments",
      nextNone: "None is planned now.",
      last: "Last run",
      lastNone: "No run yet.",
      openRun: "Open the run",
      missed: (count: number) => `${count} missed`,
      missedMore: "At least 100 missed",
      missedAbout: "Moments at which the job did not run, because nothing was there to start it.",
      history: "History",
      statuses: {
        running: "Running",
        succeeded: "Done",
        failed: "Failed",
        cancelled: "Cancelled",
        skipped_pressure: "Not run: the machine was busy",
        skipped_quiet: "Held by quiet hours",
        skipped_missed: "Missed, not run",
      } as Readonly<Record<string, string>>,
      failures: (count: number) => `${count} failed in a row`,
      rights: "What it may do",
      rightsNone: "It has no rights of its own.",
      rightsHeld: "Its runs can do nothing else.",
      pausedBy: "It starts nothing until you resume it.",
      rightNames: {
        fs_read: (scopes: string) => `Read files in ${scopes}`,
        fs_write: (scopes: string) => `Change files in ${scopes}`,
        process_exec: (scopes: string) => `Start programs: ${scopes}`,
        network_connect: (scopes: string) => `Connect to ${scopes}`,
        secret_use: (scopes: string) => `Use a secret: ${scopes}`,
        memory_read: (scopes: string) => `Read the memory: ${scopes}`,
        memory_write: (scopes: string) => `Change the memory: ${scopes}`,
        session_read: (scopes: string) => `Read conversations: ${scopes}`,
        ledger_read: (scopes: string) => `Read the ledger: ${scopes}`,
        gateway_send: (scopes: string) => `Send through a gateway: ${scopes}`,
        cron_register: (scopes: string) => `Make other jobs: ${scopes}`,
        screen_capture: (scopes: string) => `Capture the screen: ${scopes}`,
        microphone_record: (scopes: string) => `Record from the microphone: ${scopes}`,
        browser_control: (scopes: string) => `Control a browser: ${scopes}`,
        container_run: (scopes: string) => `Run containers: ${scopes}`,
        remote_shell: (scopes: string) => `Open a shell on another machine: ${scopes}`,
        ui_panel: (scopes: string) => `Show a panel: ${scopes}`,
        model_call: (scopes: string) => `Call a model: ${scopes}`,
      } as Readonly<Record<string, (scopes: string) => string>>,
      startNow: "Start now",
      startTitle: (name: string) => `Start "${name}" now?`,
      startAbout:
        "One run is asked for. It starts when the job is free. Pressing again before that asks for the same run.",
      startYes: "Yes, start it now",
      asked: (since: string) =>
        `A run is asked for since ${since}. It starts when the job is free.`,
      startPaused: "Resume it first to start it now.",
      pause: "Pause",
      pauseTitle: (name: string) => `Pause "${name}"?`,
      pauseAbout: "It starts nothing until you resume it. What runs now goes on to its end.",
      pauseYes: "Yes, pause it",
      resume: "Resume",
      resumeTitle: (name: string) => `Resume "${name}"?`,
      resumeAbout:
        "The schedule goes on from now. What came while the job was paused does not run.",
      resumeYes: "Yes, resume it",
      newJob: "New job",
      newAbout:
        "First the schedule, then the yes. Nothing is saved until you say yes to what you see.",
      name: "Name",
      nameHint: "One line, up to 64 characters.",
      noName: "Write a name.",
      when: "When",
      noWhen: "Write when.",
      whenHint:
        "In words, in Greek or English. For example: every Monday at 9, on weekdays at 8:30, in 20 minutes. Or the name of an event: when calendar_changed happens.",
      what: "What the job says",
      noWhat: "Write what it says.",
      whatHint: "The job says exactly this. It asks no model.",
      zone: "Time zone",
      zoneHint:
        "Every moment is on the clock of this zone. The zone of this browser is filled in first.",
      zoneWrong: "This is no time zone. One is, for example, Europe/Athens.",
      look: "Look at the next moments",
      before: "Before you say yes",
      schedule: "Schedule",
      saveOpen: "Save the job",
      saveTitle: "Save this job?",
      saveAbout:
        "The job is saved with the moments that you see here. If they change before you say yes, nothing is saved and you look at them again.",
      saveYes: "Yes, save this job",
      saved: "Saved. The job is in the list.",
    },
    devices: {
      title: "Devices",
      about:
        "The phones that are paired with this computer. A phone sees and answers only what its pairing allows, and you can withdraw a pairing here.",
      listTitle: "Paired devices",
      none: "No device is paired with this computer.",
      acts: "It can answer for you",
      noPhone: "It is allowed to answer for you, but no phone is paired with WhatsApp yet",
      reads: "It only reads",
      paired: (time: string) => `Paired ${time}`,
      withdraw: "Withdraw",
      withdrawTitle: (name: string) => `Withdraw "${name}"?`,
      withdrawAbout:
        "The device sees nothing more and answers nothing from now on, within seconds. It can be paired again with a new code.",
      withdrawYes: "Yes, withdraw it",
      withdrawn: (name: string) => `${name} is withdrawn.`,
      pairTitle: "Pair a phone",
      pairAbout:
        "The page makes a picture for the camera of the phone, and four words for whoever types them. They count once, and for two minutes.",
      acting: "Let it answer for me",
      actingAbout: "Off: the phone only reads. It cannot answer questions unless you turn this on.",
      make: "Make the words",
      scan: "Point the camera of the phone at this picture and open the address that it finds.",
      picture: "Picture for the camera of the phone, with the address and the four words",
      orOpen: "Or open this address in the phone:",
      wordsOnce: "Type these words in the phone. They are shown once.",
      wordsOver: "The time of these words is over. Make new ones.",
      until: (time: string) => `They count until ${time}.`,
      pairedNow: "A phone has paired. Its words are gone, and the list shows it.",
      noHome:
        "To pair a phone, this server needs an address on your home network. Start it with the home-network option: web --home-lan ADDR --cert FILE --key FILE. ADDR is one private address of this computer.",
      refresh: "Look again",
    },
    channels: {
      title: "Channels and webhooks",
      about:
        "How messages reach this computer: from the phones that you connect, and from other programs, through webhooks.",
      whatsapp: "WhatsApp",
      phones: "Phones",
      phonesNone: "No phone is connected to this computer.",
      phonesAbout:
        "A connected phone shows what the harness does. You choose whether it can also answer its questions for you.",
      acts: "It can answer for you",
      reads: "It only reads",
      paired: (time: string) => `Connected ${time}`,
      takeAway: "Disconnect",
      takeTitle: (name: string) => `Disconnect "${name}"?`,
      takeAbout:
        "The phone sees nothing and answers nothing from now on. You can connect it again.",
      takeYes: "Yes, disconnect it",
      taken: (name: string) => `${name} is disconnected.`,
      pair: "Connect a phone",
      pairAbout:
        "The words that pair a phone are made on the Devices page, which also lists the phones that are paired.",
      pairLink: "Open Devices to connect a phone",
      again: "Look at the phones again",
      webhooks: "Webhooks",
      webhooksNone: "There is no webhook yet.",
      webhooksAbout:
        "A webhook is an address where another program leaves a message. A message without the right secret is refused.",
      address: "Address",
      event: "Event",
      starts: "Starts",
      startsNone: (event: string) =>
        `No job yet. On the page “Scheduled jobs”, write as its time: when ${event} happens`,
      secret: "Secret",
      secretSet: "Set",
      secretNotSet: "Not set, so every message is refused",
      waiting: (count: number) => (count === 1 ? "1 message waits" : `${count} messages wait`),
      add: "Add a webhook",
      addAbout: "Messages to its address are taken from the moment you add it.",
      name: "Name",
      nameHint: "Up to 40 small Latin letters, digits and dashes. It begins with a letter.",
      nameTaken:
        "There is a webhook with this name. Choose another name, or switch on that it replaces the old one.",
      eventHint: "Up to 64 small Latin letters, digits and _. It begins with a letter.",
      secretLabel: "Secret (optional)",
      secretHint:
        "Leave it empty and the harness makes one. It is shown once, after you add the webhook.",
      secretForm: "A secret begins with whsec_ and goes on in base64, for 24 to 64 bytes.",
      replace: "Replace the webhook with this name",
      replaceAbout:
        "On: the old one gets the new event and the new secret, and its old secret counts no more.",
      addButton: "Add the webhook",
      added: "Added. Its secret is shown below, once.",
      addedOwn: "Added, with the secret that you gave.",
      shownOnce: "Copy it now. It is not shown again.",
      webhookTitle: (name: string) => `Take the webhook "${name}" away?`,
      webhookAbout: "Messages to its address are refused from now on, and its secret is deleted.",
      webhookTake: "Take away",
      webhookYes: "Yes, take it away",
      webhookTaken: (name: string) => `The webhook ${name} is taken away.`,
    },
    background: {
      title: "Commands in the background",
      about:
        "A run can leave a command at work and go on. It ends with the harness, and its end is told to the conversation that began it.",
      none: "No command has run in the background.",
      states: { running: "Running", lost: "Lost: the harness stopped while it ran" },
      ends: {
        exited: "Ended",
        signal: "Ended by another program",
        deadline: "Stopped: its time was over",
        output_limit: "Stopped: it printed too much",
        stopped: "Stopped",
      } as Readonly<Record<string, string>>,
      code: (code: string) => `exit code ${code}`,
      began: (time: string) => `Began ${time}`,
      printed: (size: string) => `Printed ${size}`,
      run: "Open the run that began it",
      read: "To read what it printed, or to stop it, use the terminal:",
    },
    whatsapp: {
      risk: "This uses a program that is not from WhatsApp. WhatsApp may restrict an account that uses one.",
      turnOn: "Use WhatsApp",
      turnOnAbout:
        "You write to yourself, and the harness answers in that chat. Nobody else can speak to it. Off, nothing connects.",
      states: {
        off: "Switched off",
        notPaired: "On, and not paired with your phone yet",
        waiting: "Paired, and not connected now. The lasting program makes the connection",
        connected: "Connected",
      },
      numbers: "Phone numbers",
      given: "Given",
      notGiven: "Not given yet",
      numbersWrong: "The file with the numbers is not right:",
      library: "The program for WhatsApp",
      libraries: {
        installed: "Installed",
        not_installed: "Not installed",
        not_safe: "In a place that is not safe, so it is not used",
        not_checked: "Nobody has looked, because WhatsApp is switched off",
      },
      approvals: "Questions of the harness",
      answers: "You can answer them in WhatsApp",
      answersNot: "You answer them at this computer",
      waits: "Messages that wait to be sent",
      first: {
        on: "To pair your phone, turn WhatsApp on first.",
        library: "To pair your phone, install the program first. Type this in the terminal:",
      },
      pair: "Pair my phone",
      pairTitle: "Pair your phone with this computer?",
      pairAbout:
        "This computer becomes one more device of your WhatsApp account, like WhatsApp Web. It can read your messages from then on, and the harness uses only the chat with yourself.",
      pairYes: "Pair it",
      codeComes: "The code is on its way.",
      scan: "On the phone, open WhatsApp, Linked devices, Link a device, and point the camera here.",
      picture: "The code that your phone reads",
      until: (time: string) => `The pairing ends at ${time} when no phone has read the code.`,
      stop: "Stop the pairing",
      ends: {
        paired: "Your phone is paired.",
        refused: "WhatsApp has refused the pairing. Nothing is left of it.",
        timeout: "No phone has read the code in time. Nothing is left of it.",
        stopped: "The pairing was stopped. Nothing is left of it.",
        busy: "Another pairing is under way on this computer, in a terminal or from another page. Stop it there, or wait: it ends by itself after some minutes.",
        failed: "The pairing could not begin. Try it in the terminal, which says why.",
      },
      removeAbout: "To take this computer out of your account again, type this in the terminal:",
    },
    voice: {
      title: "Voice",
      about:
        "You can send voice notes and hear the answers. All of it stays on this computer, with programs and models that you installed yourself.",
      switches: "Switches",
      hear: "Understand voice notes",
      hearAbout:
        "A voice note of your phone or of WhatsApp becomes words, and so does a sound file that a task reads. Off, you are asked to write.",
      speak: "Read answers aloud",
      speakAbout:
        "An answer becomes sound when you press for it, and in WhatsApp when you have sent a voice note.",
      hearing: "Understanding",
      hearingAbout:
        "A voice note becomes a request. The first program in the list that is there is used.",
      none: "No program for understanding voice notes is set up.",
      noneHow:
        'Name one in config/voice.json in the folder of the harness, for example {"hearing": [{"kind": "whisper.cpp", "model": "/models/ggml-small.bin"}]}. Its status is shown here then.',
      speaking: "Speaking",
      speakingAbout:
        "An answer can come back as sound. Each language is spoken by the first program in the list that has its voice.",
      el: "Greek",
      en: "English",
      speaks: (language: string) => `${language}: here.`,
      speaksBy: (language: string, name: string) => `${language}: ${name}`,
      speaksNone: (language: string) => `${language}: no program speaks it yet.`,
      present: "Here.",
      missing: (sentence: string) => `Missing: ${sentence}`,
      checked: "Before it runs, the file of the model is checked against its digest.",
      notChecked:
        "Nobody checks whether the file of the model has changed: no digest is written for it.",
      license: (name: string) => `License: ${name}`,
      sound: "Sound and sandbox",
      soundAbout:
        "Every program for sound runs in a sandbox, with no network. Voice notes from messengers need ffmpeg.",
      ffmpegYes: "ffmpeg is here: voice notes from messengers can be read.",
      ffmpegNo:
        "ffmpeg is not here: a voice note from a messenger cannot be read. A WAV file needs none.",
      wall: (name: string) => `Sandbox: ${name}.`,
      speedTitle: "Speed",
      speedNone: "There is no setting for the speed of the speech yet.",
      test: "Test sentence",
      testAbout: "Opening this page opens no microphone and plays no sound.",
      testSentence: "Good morning. This is the voice that reads the answers to you.",
      testHear: "Hear it",
      testNone: "You cannot hear a test sentence from here:",
    },
    persona: {
      title: "Persona",
      about:
        "How the harness should speak to you: the tone and the form of address. It is your wish, and it gives no right: it changes no rule, no permission and no tool.",
      readsNote:
        "A change counts from your next run. A run reads the text once, when it starts, and keeps it to its end. Scheduled jobs, helpers and tests do not get it.",
      text: "Your persona",
      textHint:
        "Plain text, in any language. At most 1,000 tokens: about 400 words in English or 140 in Greek always fit.",
      editTitle: "Your text",
      removed: "Taken out",
      added: "Added",
      counting: "Counting…",
      countNone: "The tokens cannot be counted right now, so the text cannot be saved.",
      count: (tokens: string, limit: string) => `${tokens} tokens of ${limit}`,
      countEstimate:
        "This is an estimate, and it is on the safe side: there is no tokenizer for your model here. The real number is usually smaller.",
      over: (tokens: string, limit: string) =>
        `${tokens} tokens of ${limit}: too long. Shorten it before you save.`,
      tooLong: "The text is far too long to be counted. Shorten it before you save.",
      diffTitle: "What changes",
      diffNone: "Nothing changes.",
      save: "Save the persona",
      saveTitle: "Save this persona?",
      saveAbout: "The version before it is kept beside the file, so that you can go back to it.",
      saveYes: "Yes, save it",
      saved: "Saved. The version before is kept.",
      wentBack: "Done. The version before is in force again.",
      readAgain: "Read the text in force again",
      back: "Go back to the version before",
      backTitle: "Go back to the version before?",
      backAbout:
        "The text in force now is kept as the version before, so you can change your mind.",
      backYes: "Yes, go back",
      none: "You have not written a persona. The harness speaks as always.",
      ready: "Begin with a ready text",
      readyAbout:
        "It goes into the field and nowhere else. Change it as you like: nothing is saved before you say so.",
    },
    tools: {
      title: "Tool servers",
      about:
        "Programs and addresses that give the harness more tools. None starts on its own: when a run needs one, it asks you first.",
      servers: "Servers",
      name: "Name",
      kind: "Kind",
      program: "Program",
      address: "Address",
      runs: "Runs",
      from: "Where it is kept",
      own: "Your own file, for every project",
      projectNote:
        "The project keeps this server in its own file. This page reads it and does not change it.",
      without: "Left out, because it looks like a credential:",
      hidden: "Another server with this name is used instead, so this one starts nothing.",
      replace: "Replace the server with this name",
      replaceAbout:
        "Without it a name that is taken is refused. With it, the server with this name in your own file is replaced.",
      project: "This project's file",
      variables: "Variables",
      none: "No tool server yet",
      noneAbout: "Add one below. Until then, runs have only the tools that come with the harness.",
      add: "Add a tool server",
      addName: "Name of the server",
      nameWrong:
        "Latin letters, digits, - and a single _, up to 32. It begins and ends with a letter or a digit.",
      noCommand: "Write which program.",
      urlWrong: "Write the whole address. It begins with https:// or http://.",
      addKind: "Kind",
      addCommand: "Program to run",
      addArgs: "Arguments, one line each",
      addArgsHint: "Each line is given to the program exactly as it stands.",
      addUrl: "Address",
      addAbout:
        "The server is written into your own file, for every project. It starts nothing: a run asks before it starts one.",
      addWrite: "Add the server",
      remove: (name: string) => `Remove ${name}`,
      removeAbout:
        "It is taken out of your own file, for every project. A project's own file keeps its server.",
      removeYes: "Remove the server",
      removed: (name: string) => `${name} is removed.`,
      added: "The server is added",
      notes: "What was not read from the files",
    },
  },
  {
    common: {
      saved: "Αποθηκεύτηκε",
      changed:
        "Κάτι άλλο άλλαξε αυτό από τότε που το είδες. Φαίνεται όπως είναι τώρα: κοίτα το, και διάλεξε ξανά.",
      refused: "Δεν αποθηκεύτηκε.",
      notMeasured: "Δεν έχει μετρηθεί ακόμη",
      reading: "Διαβάζεται ακόμη…",
      notRead: "Δεν διαβάστηκε",
      notSet: "Δεν έχει οριστεί",
      notOnServer: "Δεν υπάρχει ακόμη στον διακομιστή",
      defaultLabel: "Προεπιλογή",
      costLabel: "Κόστος",
      backLabel: "Πώς γυρίζει πίσω",
      noProject:
        "Δεν είναι ανοιχτό έργο εδώ. Ξεκίνα τη σελίδα μέσα σε ένα έργο για να δεις τις ρυθμίσεις του.",
      none: "Τίποτα ακόμη",
    },
    overview: {
      title: "Ρυθμίσεις",
      about:
        "Τι επιτρέπεται να κάνει το harness σε αυτόν τον υπολογιστή, τι περιμένει το ναι σου και τι λείπει. Κάθε διακόπτης λέει τι κάνει, πώς είναι στην αρχή, τι κοστίζει και πώς τον γυρίζεις πίσω.",
      on: "Τι είναι ανοιχτό",
      evolution: {
        label: "Εξέλιξη",
        about:
          "Το harness μπορεί να δοκιμάζει αλλαγές στον εαυτό του και να κρατά όσες περνούν τους ελέγχους.",
        defaultText: "Κλειστή. Αν το αρχείο της ρύθμισης λείπει ή έχει χαλάσει, μετρά ως κλειστή.",
        cost: "Δεν έχει μετρηθεί ακόμη",
        back: "Κλείσε την ξανά εδώ.",
      },
      growth: {
        label: "Ανάπτυξη",
        about:
          "Το harness μπορεί να φτιάχνει νέα κομμάτια για τον εαυτό του και να κρατά όσα περνούν τους ελέγχους.",
        defaultText: "Κλειστή. Αν το αρχείο της ρύθμισης λείπει ή έχει χαλάσει, μετρά ως κλειστή.",
        cost: "Δεν έχει μετρηθεί ακόμη",
        back: "Κλείσε την ξανά εδώ.",
      },
      promote: {
        label: "Αυτόματη προαγωγή",
        about:
          "Το harness μπορεί να δέχεται τις αλλαγές του χωρίς το ναι σου, αλλά μόνο όσο ο πυρήνας του είναι σφραγισμένος.",
        defaultText: "Κλειστή. Μόνο εσύ την ανοίγεις, σε αυτόν τον υπολογιστή.",
        cost: "Ο διακόπτης μόνος του δεν ξοδεύει τίποτα",
        back: "Κλείσε την ξανά εδώ.",
      },
      away: {
        title: "Λειτουργία απουσίας",
        about:
          "Όσο είναι ανοιχτή, χωρίς εσένα συνεχίζει μόνο η δουλειά που όρισες, μέσα στο ποσό που έδωσες. Αυτή η σελίδα μόνο τη δείχνει.",
        off: "Κλειστή",
        on: "Ανοιχτή",
        since: "Από",
        until: "Έως",
        reason: "Λόγος",
        endedBy: "Τελείωσε",
        ends: {
          time: "γιατί πέρασε η ώρα της",
          battery: "γιατί έπεσε η μπαταρία",
          person: "γιατί την έκλεισες εσύ",
        },
        mayRun: "Τι μπορεί να τρέχει όσο λείπεις",
        works: { cron: "Προγραμματισμένες δουλειές", trials: "Δοκιμές των δικών του αλλαγών" },
        nothing: "Τίποτα",
        budget: "Ποσό που μπορεί να ξοδέψει",
        noBudget: "Δεν έχει δικό της όριο",
      },
      waits: "Τι περιμένει το ναι σου",
      waitsLink: (n, isMore) =>
        isMore
          ? `Πάνω από ${n} σημειώσεις περιμένουν το ναι σου`
          : n === 1
            ? "1 σημείωση περιμένει το ναι σου"
            : `${n} σημειώσεις περιμένουν το ναι σου`,
      waitsNone: "Καμία σημείωση της μνήμης δεν περιμένει το ναι σου.",
      missing: "Τι λείπει",
      ready: "Το harness είναι έτοιμο να δουλέψει.",
      notReady:
        "Το harness δεν είναι έτοιμο. Κάθε γραμμή από κάτω λέει τι λείπει και τι να κάνεις.",
      missingNone: "Αυτός ο διακομιστής έχει όλα τα μέρη της σελίδας.",
      unavailable: (what: string) => `Δεν υπάρχει ακόμη στον διακομιστή: ${what}.`,
      pairing: "Σύνδεση τηλεφώνου",
      noPairing:
        "Ένα τηλέφωνο έρχεται από το οικιακό δίκτυο, και αυτός ο διακομιστής δεν έχει διεύθυνση εκεί. Σταμάτησέ τον και ξεκίνα τον έτσι, με τη διεύθυνση αυτού του υπολογιστή και ένα πιστοποιητικό για αυτή:",
      other: "Ένα μέρος αυτής της σελίδας",
      details: "Όλοι οι έλεγχοι της διάγνωσης",
    },
    models: {
      title: "Μοντέλα και κλειδιά",
      about:
        "Τα μοντέλα που μπορεί να ρωτά το harness, ποιο χρησιμοποιεί όταν δεν λες άλλο, και τα κλειδιά τους. Ένα κλειδί το γράφεις εδώ και δεν φαίνεται ποτέ ξανά: η σελίδα λέει μόνο αν υπάρχει.",
      models: "Μοντέλα",
      table: "Κάθε μοντέλο και το προφίλ του",
      model: "Μοντέλο",
      provider: "Πάροχος",
      context: "Χωράει (tokens)",
      maxOut: "Μεγαλύτερη απάντηση (tokens)",
      picture: "Μια εικόνα (tokens)",
      noPictures: "Δεν παίρνει",
      efforts: "Επίπεδα προσπάθειας",
      noEffort: "Δεν του λέγεται",
      priced: "Έχει τιμή",
      profile: "Προφίλ",
      evidence: "Απόδειξη",
      yes: "Ναι",
      no: "Όχι",
      profileNote:
        "Το προφίλ λέει πώς δουλεύει καλύτερα το harness με ένα μοντέλο, και βγαίνει από μια μέτρηση. Η μέτρηση στέλνει πραγματικά αιτήματα, οπότε με ένα μοντέλο επί πληρωμή κοστίζει χρήματα. Για να μετρήσεις ένα, γράψε αυτό στο τερματικό:",
      alsoCalled: (names) => `Λέγεται και ${names}`,
      nameWaits: (name, model) => `Το όνομα ${name} περιμένει το ${model}, που δεν είναι πια εδώ`,
      namesBroken: "Τα δεύτερα ονόματα δεν διαβάζονται",
      namesAbout:
        "Ένα μοντέλο μπορεί να έχει και δεύτερο όνομα, πιο σύντομο για το πληκτρολόγιο. Του το δίνεις στο τερματικό:",
      defaultChoose: "Προεπιλεγμένο μοντέλο",
      defaultAbout: "Χρησιμοποιείται όταν μια εκτέλεση δεν λέει ποιο μοντέλο θέλει.",
      defaultNow: (model) => `Τώρα: ${model}`,
      noDefault:
        "Δεν έχεις διαλέξει κανένα ακόμη, οπότε κάθε εκτέλεση πρέπει να λέει το μοντέλο της.",
      defaultNew: "Νέο προεπιλεγμένο μοντέλο",
      noModels: "Κανένας πάροχος δεν έχει μοντέλο ακόμη.",
      makeDefault: "Κάνε το προεπιλογή",
      makeDefaultAbout: (model: string) =>
        `Όποια εκτέλεση δεν λέει μοντέλο θα χρησιμοποιεί το ${model}. Η αλλαγή γράφεται σε αυτόν τον υπολογιστή και ισχύει από την επόμενη εκτέλεση.`,
      keys: "Κλειδιά",
      keySet: "υπάρχει κλειδί",
      keyUnset: "δεν υπάρχει κλειδί",
      noKeyName: "αυτός ο πάροχος δεν χρειάζεται κλειδί.",
      keyValue: "Κλειδί",
      keyValueHint: "Αποθηκεύεται και δεν φαίνεται ποτέ ξανά.",
      keyWrite: "Αποθήκευσε το κλειδί",
      keyRemove: "Σβήσε το κλειδί",
      keyRemoveAbout:
        "Το κλειδί σβήνεται από αυτόν τον υπολογιστή. Ο πάροχος δεν μπορεί να χρησιμοποιηθεί ώσπου να γράψεις νέο.",
      keyRemoveOne:
        "Το κλειδί σβήνεται από αυτόν τον υπολογιστή. Οι εκτελέσεις συνεχίζουν με τα άλλα κλειδιά αυτού του παρόχου.",
      severalKeys: (provider, count) =>
        `Ο πάροχος ${provider} έχει ${count} κλειδιά. Χρησιμοποιείται το πρώτο που είναι αποθηκευμένο και δεν έφτασε σε όριο, με αυτή τη σειρά. Η λίστα αλλάζει στο config/models.json.`,
      keyRemoved: "Το κλειδί σβήστηκε",
      keyWritten: "Το κλειδί αποθηκεύτηκε",
      noProviders: "Δεν έχει ρυθμιστεί κανένας πάροχος ακόμη.",
      noProvidersAbout:
        "Τα μοντέλα μπαίνουν στο αρχείο των μοντέλων, σε αυτόν τον υπολογιστή. Ώσπου να υπάρξει ένα, καμία εκτέλεση δεν μπορεί να ρωτήσει μοντέλο.",
      search: "Ψάξε για μοντέλα",
    },
    logs: {
      title: "Καταγραφές",
      about:
        "Τι άφησε πίσω της κάθε εκτέλεση: πότε τελείωσε, πόσο κράτησε και πόσα βήματά της απέτυχαν. Το κείμενο της εκτέλεσης δεν κρατιέται ποτέ εδώ.",
      numbers: "Με αριθμούς",
      listed: "Καταγραφές που φαίνονται",
      failedCount: "Από αυτές, με βήμα που απέτυχε",
      slowest: "Η πιο αργή από αυτές",
      more: "Δείξε κι άλλες",
      moreTitle: "Παλιότερες",
      moreAbout: "Υπάρχουν κι άλλες. Οι αριθμοί μετρούν μόνο όσες φαίνονται.",
      none: "Δεν υπάρχει καταγραφή ακόμη. Ένα βήμα αφήνει καταγραφή μόνο όσο οι έλεγχοι (hooks) είναι ανοιχτοί, και σε νέο προφίλ είναι κλειστοί.",
      noneWithError: "Καμία από όσες φαίνονται δεν έχει βήμα που απέτυχε.",
      onlyErrors: "Μόνο όσες έχουν βήμα που απέτυχε",
      metrics: "Μετρήσεις",
      list: "Πρόσφατες καταγραφές",
      steps: (n: string) => (n === "1" ? "1 βήμα" : `${n} βήματα`),
      failed: (n: string) => (n === "1" ? "1 βήμα απέτυχε" : `${n} βήματα απέτυχαν`),
      fine: "Κανένα βήμα δεν απέτυχε",
      moreFailed:
        "Ο διακομιστής δεν απάντησε. Όσες φαίνονται μένουν, και μπορεί να είναι παλιές. Δοκίμασε ξανά.",
    },
    privacy: {
      title: "Απόρρητο",
      about:
        "Τι μπορεί να στείλει κάτι έξω από αυτόν τον υπολογιστή, όπως το λέει ο διακομιστής. Ένα νέο προφίλ δεν στέλνει τίποτα από μόνο του. Οι διακόπτες αλλάζουν στη σελίδα της επισκόπησης· εδώ μόνο φαίνονται.",
      allowed: "Επιτρέπεται",
      notAllowed: "Δεν επιτρέπεται",
      switches: {
        title: "Διακόπτες",
        about:
          "Τρεις διακόπτες που αποφασίζουν τι μπορεί το harness να αλλάξει στον εαυτό του. Κανένας τους δεν αφήνει κάτι να φύγει από αυτόν τον υπολογιστή: ο πίνακας από κάτω δείχνει τι μπορεί.",
        evolution: "Εξέλιξη",
        growth: "Ανάπτυξη",
        promote: "Αυτόματη προαγωγή",
        change: "Άλλαξέ τους στην επισκόπηση",
      },
      providers: {
        title: "Πάροχοι μοντέλων",
        about:
          "Σε ποια διεύθυνση στέλνονται οι ερωτήσεις για κάθε μοντέλο. Από το κλειδί φαίνεται μόνο το όνομα, ποτέ το ίδιο.",
        none: "Δεν έχει ρυθμιστεί ακόμη πάροχος μοντέλου.",
        address: "Διεύθυνση",
        dialect: "Διάλεκτος",
        key: "Κλειδί",
        noKey: "Δεν χρειάζεται κλειδί",
        keySet: (name: string) => `Υπάρχει, με το όνομα ${name}`,
        keyNotSet: (name: string) => `Λείπει ακόμη: ${name}`,
      },
      tools: {
        title: "Διακομιστές εργαλείων",
        about:
          "Ένα πρόγραμμα που τρέχει σε αυτόν τον υπολογιστή, ή μια διεύθυνση στο διαδίκτυο στην οποία το harness στέλνει αιτήματα.",
        none: "Δεν έχει ρυθμιστεί διακομιστής εργαλείων.",
        kind: "Τι είναι",
        kinds: {
          stdio: "Πρόγραμμα σε αυτόν τον υπολογιστή",
          http: "Διεύθυνση στο διαδίκτυο",
        } as Readonly<Record<string, string>>,
        runs: "Πρόγραμμα ή διεύθυνση",
      },
      network: {
        title: "Τι μπορεί να χρησιμοποιεί το δίκτυο",
        about:
          "Κάθε μέρος του harness που μπορεί να συνδεθεί κάπου ή αφήνει κάποιον να μπει: τι στέλνει και πώς κλείνει. Ό,τι δεν είναι σε αυτή τη λίστα δεν συνδέεται. Το harness δεν ψάχνει για ενημερώσεις και δεν στέλνει αναφορές για λάθη.",
        onNow: "Τώρα είναι ανοιχτό",
        yes: "Ναι",
        no: "Όχι",
        noneOut:
          "Τώρα δεν είναι ανοιχτό τίποτα που να μπορεί να στείλει κάτι έξω από αυτόν τον υπολογιστή.",
        someOut: (names: string) =>
          `Είναι ανοιχτά τώρα και μπορούν να στείλουν κάτι έξω από αυτόν τον υπολογιστή: ${names}.`,
        columns: {
          reaches: "Συνδέεται με",
          sends: "Τι στέλνει",
          fresh: "Σε νέο προφίλ",
          off: "Πώς κλείνει",
          setting: "Ρύθμιση",
        },
        reach: {
          provider: "Τη διεύθυνση ενός παρόχου μοντέλων",
          tool_server: "Τη διεύθυνση του διακομιστή εργαλείων",
          collector: "Τον συλλέκτη που όρισες",
          anywhere: "Όπου θέλει εκείνο το πρόγραμμα",
          feeds: "Δημόσιες λίστες με νέες εκδόσεις",
          allowed_hosts: "Μόνο τους διακομιστές που επιτρέπεις σε μια εκτέλεση",
          stored_computers: "Μόνο τους υπολογιστές που έχεις αποθηκεύσει ως θέση",
          repository: "Μόνο τη διεύθυνση του αποθετηρίου που ονομάζεις",
          home_network: "Τηλέφωνα στο δίκτυο του σπιτιού σου, που έρχονται σε αυτό",
          this_computer: "Μόνο αυτόν τον υπολογιστή",
        },
        defaults: {
          off: "Κλειστό",
          when_asked: "Μόνο όταν το ζητάς",
          by_setting: "Κλειστό, ώσπου να το ρυθμίσεις",
          by_command: "Μόνο όσο τρέχει η εντολή του",
          tests_only: "Μόνο στις δοκιμές",
        },
        collector: {
          isSet: "Διεύθυνση που ορίστηκε",
          none: "Καμία",
          broken:
            "Το αρχείο υπάρχει, αλλά δεν έχει διεύθυνση που να μετράει. Τίποτα δεν μπορεί να φύγει.",
          eachTime: "Μόνο όταν πεις ναι για μία εκτέλεση στο τερματικό",
        },
        cannotBeOff: "Δεν υπάρχει κάτι να κλείσεις: τίποτα δεν το ανοίγει.",
        rows: {
          model_provider: {
            title: "Πάροχοι μοντέλων",
            sends:
              "Όσα λέει μια εκτέλεση: τα λόγια σου, κομμάτια από τα αρχεία σου και τα αποτελέσματα των εργαλείων, μαζί με το κλειδί του παρόχου.",
            off: "Βγάλε τον πάροχο από το αρχείο των μοντέλων, ή δούλεψε μόνο με μοντέλο που τρέχει σε αυτόν τον υπολογιστή.",
          },
          tool_servers: {
            title: "Διακομιστές εργαλείων σε διεύθυνση του διαδικτύου",
            sends: "Όσα δίνει μια εκτέλεση σε ένα εργαλείο του. Πριν από την πρώτη χρήση σε ρωτά.",
            off: "Βγάλε τον διακομιστή από τη σελίδα των διακομιστών εργαλείων.",
          },
          tool_server_sign_in: {
            title: "Σύνδεση σε διακομιστή εργαλείων",
            sends:
              "Το όνομα αυτού του προγράμματος και τα δικαιώματα που θέλεις εκεί, αφού πεις ναι. Συνδέεσαι σε μια σελίδα του browser σου, και η απάντησή της γυρίζει σε αυτόν τον υπολογιστή. Αργότερα ο πυρήνας ανανεώνει το διακριτικό.",
            off: "Μην τρέξεις την εντολή. Ό,τι έχει κρατηθεί σβήνει με `mcp signout`.",
          },
          tool_programs: {
            title: "Διακομιστές εργαλείων που είναι πρόγραμμα",
            sends:
              "Εδώ το harness δεν στέλνει τίποτα έξω. Όμως ένα τέτοιο πρόγραμμα το έφτιαξε κάποιος άλλος και δουλεύει όπως κάθε πρόγραμμά σου: το harness δεν το περιορίζει.",
            off: "Βγάλε τον διακομιστή από τη σελίδα των διακομιστών εργαλείων.",
          },
          plugin_address: {
            title: "Πρόσθετα από μια διεύθυνση",
            sends:
              "Τη διεύθυνση που ονομάζεις, στον δικό της διακομιστή, αφού πεις ναι. Τη ζητά το git αυτού του υπολογιστή, χωρίς τις ρυθμίσεις και τους κωδικούς σου. Σε διεύθυνση ssh απαντά για σένα ο agent των κλειδιών σου. Οι εντολές `plugin updates` και `plugin update` ρωτούν ξανά εκεί, και μόνο όταν τις τρέξεις.",
            off: "Μην τρέξεις την εντολή. Ό,τι έχει έρθει μένει, ώσπου να βγάλεις το πρόσθετο.",
          },
          model_facts: {
            title: "Ερωτήσεις για ένα τοπικό μοντέλο",
            sends:
              "Το όνομα του μοντέλου, στον διακομιστή του σε αυτόν τον υπολογιστή. Κανένα κείμενό σου.",
            off: "Βγάλε τον πάροχο από το αρχείο των μοντέλων.",
          },
          local_model_probe: {
            title: "Αναζήτηση για τοπικά μοντέλα",
            sends: "Ένα αίτημα για τη λίστα των μοντέλων. Κανένα κείμενό σου.",
            off: "Άδειασε τη λίστα με τις θύρες στο αρχείο των μοντέλων.",
          },
          memory_embedding: {
            title: "Αναζήτηση με νόημα",
            sends:
              "Τα κείμενα των σημειώσεών σου και την ερώτησή σου, σε έναν διακομιστή αυτού του υπολογιστή. Διεύθυνση άλλου υπολογιστή δεν γίνεται δεκτή.",
            off: "Μένει κλειστή, όσο κανείς δεν ξεκινά τη μνήμη με τέτοια διεύθυνση.",
          },
          speech_server: {
            title: "Ομιλία σε κείμενο",
            sends:
              "Την ηχογράφηση της φωνής σου, σε έναν διακομιστή αυτού του υπολογιστή. Διεύθυνση άλλου υπολογιστή δεν γίνεται δεκτή.",
            off: "Βγάλε τον διακομιστή από το αρχείο της φωνής.",
          },
          trace_export: {
            title: "Βήματα μιας εκτέλεσης για τον δικό σου συλλέκτη (OTLP)",
            sends:
              "Μόνο αριθμούς, χρόνους και αποτυπώματα μίας εκτέλεσης, και μόνο αφού πεις ναι στο τερματικό για εκείνη την εκτέλεση. Κανένα κείμενό σου και κανένα όνομα αρχείου. Κλειδί πάει μαζί μόνο αν έχεις ορίσει ένα για αυτόν τον συλλέκτη.",
            off: "Βγάλε τη διεύθυνση από το αρχείο telemetry.",
          },
          whatsapp: {
            title: "WhatsApp",
            sends:
              "Τις απαντήσεις και τις ερωτήσεις του harness στη δική σου συνομιλία, και ό,τι γράφεις ή λες εκεί. Περνούν από ένα πρόγραμμα που έφτιαξε κάποιος άλλος, και από το WhatsApp.",
            off: "Κλείσε τον διακόπτη και σταμάτησε το μόνιμο πρόγραμμα.",
          },
          radar_feeds: {
            title: "Ραντάρ για νέες εκδόσεις",
            sends: "Ένα απλό αίτημα για κάθε δημόσια λίστα. Κανένα κείμενό σου.",
            off: "Κλείσε τον διακόπτη.",
          },
          browser: {
            title: "Φυλλομετρητής μιας εκτέλεσης",
            sends:
              "Όσα ζητά μια σελίδα, μόνο προς τους διακομιστές που έχεις επιτρέψει σε εκείνη την εκτέλεση. Δεν έχει cookies ούτε συνδέσεις δικές σου, όμως μια διεύθυνση που γράφει το μοντέλο μπορεί να έχει μέσα λόγια της εκτέλεσης.",
            off: "Κλείσε τον διακόπτη.",
          },
          web_pages: {
            title: "Σελίδες του διαδικτύου ως κείμενο, και αναζήτηση",
            sends:
              "Τη διεύθυνση μιας σελίδας, μόνο προς τους διακομιστές που έχεις επιτρέψει σε εκείνη την εκτέλεση. Δεν έχει cookies ούτε συνδέσεις δικές σου, όμως μια διεύθυνση που γράφει το μοντέλο μπορεί να έχει μέσα λόγια της εκτέλεσης. Τα λόγια μιας αναζήτησης πάνε μόνο στην υπηρεσία που έχεις γράψει εσύ.",
            off: "Κλείσε τον διακόπτη.",
          },
          other_computers: {
            title: "Εντολές σε άλλον υπολογιστή",
            sends:
              "Τα λόγια μιας εντολής και τις ρυθμίσεις που έχεις ορίσει για εκείνον τον υπολογιστή, κρυπτογραφημένα. Για να τον βρει, ο υπολογιστής σου ζητά τη διεύθυνσή του από έναν διακομιστή DNS, που βλέπει το όνομά του. Σε ρωτά πριν από κάθε εντολή. Ό,τι κάνει η εντολή εκεί δεν το περιορίζει τίποτα δικό μας.",
            off: "Κλείσε τον διακόπτη ή βγάλε τη θέση.",
          },
          home_network: {
            title: "Το τηλέφωνό σου, από το δίκτυο του σπιτιού",
            sends:
              "Τις σελίδες για τηλέφωνα, κρυπτογραφημένες, σε τηλέφωνο που έχεις συνδέσει εσύ. Από εκεί βλέπεις. Αν του επιτρέψεις να απαντά για σένα, από εκεί απαντάς και σε ερωτήσεις, στέλνεις μηνύματα και εικόνες, μιλάς, και ανοίγεις ή κλείνεις τη λειτουργία απουσίας.",
            off: "Ξεκίνα αυτή τη σελίδα χωρίς το --home-lan.",
          },
          studio_page: {
            title: "Αυτή η σελίδα",
            sends:
              "Η σελίδα μιλά μόνο με τον διακομιστή της σε αυτόν τον υπολογιστή, και δεν φορτώνει τίποτα από έξω.",
            off: "Σταμάτα την εντολή web.",
          },
          local_api: {
            title: "Πόρτα για άλλα προγράμματα αυτού του υπολογιστή",
            sends: "Τις απαντήσεις μιας εκτέλεσης, σε πρόγραμμα που έχει δικό σου κλειδί εισόδου.",
            off: "Κλείσε τον διακόπτη.",
          },
          webhooks: {
            title: "Υπογεγραμμένα μηνύματα που έρχονται (webhooks)",
            sends:
              "Λέει μόνο αν δέχτηκε το μήνυμα. Ένα τέτοιο μήνυμα μπορεί να ξεκινήσει μια δουλειά που το περιμένει.",
            off: "Κλείσε τον διακόπτη.",
          },
          sandbox_bridge: {
            title: "Πόρτα του κλειστού χώρου",
            sends:
              "Σήμερα τίποτα: καμία εντολή μιας εκτέλεσης δεν έχει δρόμο προς το δίκτυο, και τίποτα δεν ανοίγει αυτή την πόρτα.",
            off: "",
          },
          test_tools: {
            title: "Εργαλεία για τις δοκιμές του harness",
            sends: "Τίποτα δικό σου: τα χρησιμοποιούν μόνο οι δοκιμές.",
            off: "",
          },
        } as Readonly<
          Record<string, { readonly title: string; readonly sends: string; readonly off: string }>
        >,
      },
      eight: {
        title: "Οκτώ πράγματα που είναι κλειστά σε νέο προφίλ",
        about: "Το harness υπόσχεται αυτά τα οκτώ. Εδώ βλέπεις πού βρίσκεται σήμερα το καθένα.",
        states: {
          built: "Κλειστό, ώσπου να το ανοίξεις εσύ",
          notBuilt: "Δεν υπάρχει, άρα δεν μπορεί να τρέξει",
        },
        items: [
          { name: "Στατιστικά: μέτρηση όσων κάνεις, για κάποιον άλλον", state: "notBuilt" },
          { name: "Διάγνωση από άλλους: αναφορές για λάθη", state: "notBuilt" },
          {
            name: "Άλλο μοντέλο όταν το πρώτο δεν απαντά: μόνο όσα έχεις βάλει εσύ στη λίστα γι' αυτό",
            state: "built",
          },
          { name: "Μηνύματα μέσα από εφαρμογή μηνυμάτων (WhatsApp)", state: "built" },
          {
            name: "Δουλειά στο παρασκήνιο: οι διακόπτες της εξέλιξης και της ανάπτυξης",
            state: "built",
          },
          { name: "Αυτόματη προαγωγή", state: "built" },
          { name: "Ανέβασμα σε δημόσιο μητρώο", state: "notBuilt" },
          { name: "Χρήση από τηλέφωνο στο δίκτυο του σπιτιού σου", state: "built" },
        ] as readonly { readonly name: string; readonly state: "built" | "notBuilt" }[],
      },
    },
    limits: {
      title: "Όρια",
      about:
        "Πόση δουλειά μπορεί να γίνεται ταυτόχρονα σε αυτόν τον υπολογιστή, και πόσα επιτρέπεις να ξοδευτούν. Το harness δεν ξεπερνά ό,τι αντέχει ο υπολογιστής.",
      atOnce: {
        title: "Ταυτόχρονα",
        about: "Πόσα το πολύ, και για πόσα υπάρχει χώρος τώρα.",
        measured: "Μετρήθηκε σε αυτόν τον υπολογιστή, με αυτή την έκδοση.",
        careful:
          "Δεν έχει γίνει μέτρηση με αυτή την έκδοση. Ώσπου να γίνει, οι αριθμοί μένουν χαμηλοί.",
        kinds: {
          runs: "Εκτελέσεις",
          sandboxes: "Κλειστοί χώροι",
          test_jobs: "Βαριά προγράμματα, όπως οι δοκιμές",
          cron_jobs: "Προγραμματισμένες δουλειές",
        },
        kept: (kept: string, now: string) => `έως ${kept}, τώρα χωράνε ${now}`,
        damaged:
          "Η τελευταία μέτρηση δεν διαβάζεται. Ώσπου να γίνει νέα, οι αριθμοί μένουν χαμηλοί.",
      },
      computer: {
        title: "Αυτός ο υπολογιστής",
        about: "Ο ελεύθερος χώρος και η τελευταία μέτρηση.",
        free: "Ελεύθερος χώρος στον δίσκο",
        measured: "Τελευταία μέτρηση",
        notKnown: "Άγνωστο",
        never: "Δεν έχει γίνει ακόμη",
      },
      measure: {
        title: "Νέα μέτρηση",
        about: "Η μέτρηση γίνεται σε αυτόν τον υπολογιστή, από το τερματικό. Παίρνει λίγη ώρα.",
      },
      away: {
        title: "Όταν λείπεις",
        about: "Το περισσότερο που μπορεί να ξοδέψει η λειτουργία απουσίας όσο είναι ανοιχτή.",
        cost: "Χρήματα",
        tokens: "Tokens",
        notSet: "Δεν έχει δικό της όριο",
      },
      budget: {
        title: "Πόσα επιτρέπεις να ξοδευτούν",
        about:
          "Τα όριά σου σε tokens και σε χρήματα, όπως τα λέει το αρχείο config/limits.json. Δίπλα τους: πόσα έχουν ξοδευτεί, πόσα κρατούν οι εκτελέσεις που δουλεύουν τώρα, και πόσα μένουν.",
        inFile: "Από το αρχείο σου",
        byDefault: "Προεπιλογή",
        noLimit: "Χωρίς όριο",
        notMeasured: "Δεν έχει μετρηθεί",
        notCounted: "Εδώ δεν φαίνεται πόσα μένουν: κάθε γύρος μετριέται την ώρα που τρέχει.",
        unknownPrice: (n: string) =>
          `Κλήσεις χωρίς γνωστή τιμή: ${n}. Τα χρήματά τους λείπουν από τα ποσά.`,
        tokens: (n: string) => `${n} tokens`,
        head: { limit: "Όριο", used: "Ξοδεύτηκαν", held: "Τα κρατούν εκτελέσεις", left: "Μένουν" },
        scopes: {
          turn: "Κάθε γύρος",
          day: "Σήμερα",
          month: "Αυτόν τον μήνα",
          provider: (name: string) => `Πάροχος ${name}, σήμερα`,
          other: "Κάθε άλλος πάροχος, σήμερα",
        },
        none: "Δεν έχεις γράψει κανένα όριο ακόμη. Γι' αυτό δεν επιτρέπεται τίποτα που κοστίζει χρήματα.",
        unreadable:
          "Το αρχείο με τα όρια δεν διαβάζεται. Ώσπου να διορθωθεί, δεν επιτρέπεται καμία κλήση.",
        fix: "Διόρθωσε τη λάθος γραμμή ή γράψε ξανά το αρχείο. Η αλλαγή ισχύει αμέσως.",
        file: "Το αρχείο",
        fileAbout:
          "Τα όρια γράφονται στο config/limits.json, στον φάκελο του harness. Διαβάζεται ξανά σε κάθε κλήση, οπότε μια αλλαγή ισχύει αμέσως.",
        example: "Για παράδειγμα: έως 2 δολάρια την ημέρα, και έως 100.000 tokens σε έναν πάροχο.",
        trials: {
          title: "Δοκιμές αλλαγών",
          names: {
            max_per_cluster: "Το πολύ για το ίδιο θέμα",
            cooldown_hours: "Ώρες αναμονής ανάμεσα σε δύο",
            max_per_day: "Το πολύ την ημέρα",
            max_days: "Το πολύ ημέρες για την καθεμία",
          } as Readonly<Record<string, string>>,
        },
      },
    },
    files: {
      title: "Αρχεία",
      about:
        "Όσα κρατά το harness στον δικό του φάκελο, πόσο χώρο πιάνουν, και τι μπορείς να σβήσεις εσύ. Αυτή η σελίδα δεν αλλάζει και δεν σβήνει τίποτα. Η μέτρηση κρατά το πολύ δύο δευτερόλεπτα, και όποιο μέγεθος δεν είναι ολόκληρο το λέει.",
      harness: {
        title: "Το harness",
        about: "Όσα υπάρχουν στον φάκελο του harness, έξω από το έργο.",
        may: {
          never: "Μην το σβήσεις",
          older: "Μπορείς να σβήσεις τα παλιότερα αντίγραφα, ποτέ το τελευταίο",
          stopped: "Μπορείς να το σβήσεις όσο το harness είναι σταματημένο",
        },
        missing: "Δεν υπάρχει ακόμη",
        counted: (size: string, files: string) => `${size}, ${files}`,
        partly: (size: string, files: string) => `Τουλάχιστον ${size}, ${files}`,
        late: "Δεν πρόλαβε να μετρηθεί",
        filesOf: (n: number) => (n === 1 ? "1 αρχείο" : `${n} αρχεία`),
        partial:
          "Η μέτρηση σταμάτησε πριν τελειώσει. Όπου λέει «τουλάχιστον», ο φάκελος είναι μεγαλύτερος.",
        others: "Υπάρχουν και αυτά στον φάκελο, και η σελίδα δεν τα ξέρει. Άφησέ τα όπως είναι:",
        backup: {
          title: "Τελευταίο αντίγραφο του ledger",
          none: "Δεν υπάρχει ακόμη αντίγραφο του ledger.",
          about:
            "Το harness κρατά ένα αντίγραφο πριν αλλάξει τη μορφή του ledger. Κράτα το τελευταίο: με αυτό γυρίζεις πίσω αν χαλάσει το ledger.",
          taken: (time: string) => `Έγινε ${time}`,
        },
        rows: {
          config:
            "Οι ρυθμίσεις σου: τα μοντέλα, τα όρια, οι διακόπτες και οι κανόνες σου. Άλλαξέ τα στις δικές τους σελίδες.",
          persona: "Πώς σου μιλά το μοντέλο. Άλλαξέ το στη σελίδα της περσόνας.",
          persona_before:
            "Η περσόνα πριν από την τελευταία αλλαγή. Με αυτήν μπορείς να γυρίσεις πίσω.",
          memory: "Όσα θυμάται το harness από τη δουλειά σου. Άλλαξέ τα στη σελίδα της μνήμης.",
          skills: "Οι δικές σου δεξιότητες, για κάθε έργο.",
          instructions: "Οι δικές σου οδηγίες, για κάθε έργο.",
          commands: "Οι δικές σου εντολές, για κάθε έργο.",
          hooks: "Τα δικά σου προγράμματα που τρέχουν γύρω από ένα βήμα.",
          profiles: "Όσα ξέρει το harness για κάθε μοντέλο, ένα αρχείο για το καθένα.",
          store:
            "Αρχεία που κράτησαν οι εκτελέσεις, και κάθε κομμάτι που έμαθε το harness μαζί με τις παλιότερες εκδόσεις του.",
          live_hooks:
            "Αντίγραφα των προγραμμάτων που έμαθε το harness, για να τα τρέχει. Τα ξαναγράφει όταν τα χρειαστεί.",
          live_blueprints:
            "Αντίγραφα των έτοιμων εργασιών που έμαθε το harness. Τα ξαναγράφει όταν τα χρειαστεί.",
          candidates: "Αλλαγές του harness που ελέγχονται τώρα.",
          secrets: "Τα κλειδιά σου, κρυπτογραφημένα.",
          evals: "Οι δοκιμές με τις οποίες το harness ελέγχει τις δικές του αλλαγές.",
          ledger:
            "Το ledger: το ημερολόγιο κάθε εκτέλεσης, με το κόστος, τις αλλαγές και τις απαντήσεις σου. Μην το αλλάζεις ποτέ με το χέρι.",
          backups: "Αντίγραφα του ledger, από πριν αλλάξει η μορφή του.",
          run: "Όσα χρειάζεται το harness όσο δουλεύει, και οι φάκελοι των διακομιστών εργαλείων.",
          logs: "Όσα έγραψαν τα προγράμματα του harness, για να βρίσκονται τα λάθη.",
          recordings:
            "Βήματα που άφησες το harness να καταγράψει για να μάθει από αυτά. Τα σβήνει το πολύ σε 24 ώρες.",
          scratch:
            "Αντίγραφα αρχείων του έργου, όσο δουλεύει μια εντολή. Ό,τι περισσέψει το σβήνει η επόμενη εκτέλεση.",
          cache:
            "Μόνο όσα μπορεί να ξαναφτιάξει το harness, για παράδειγμα για να ξεκινά πιο γρήγορα.",
          voice_tmp: "Ο ήχος της φωνής, για λίγο. Το harness τον σβήνει μόνο του.",
        } as Readonly<Record<string, string>>,
      },
      project: {
        title: "Το έργο",
        about:
          "Οι φάκελοι και τα αρχεία αυτού του έργου είναι στη δική τους σελίδα, όπου μπορείς να ανοίξεις έναν φάκελο και να γυρίσεις πίσω.",
        open: "Άνοιξε το δέντρο του έργου",
      },
    },
    context: {
      title: "Πλαίσιο και μετρητής",
      about:
        "Πόσο κείμενο χωράει σε κάθε μοντέλο, πότε μια μεγάλη συνομιλία γίνεται πιο σύντομη, και πόσο σωστά μετριούνται τα tokens. Αυτή η σελίδα δεν αλλάζει κάτι από αυτά.",
      defaultTitle: "Για κάθε μοντέλο",
      defaultAbout: "Ισχύει για κάθε μοντέλο που δεν έχει δική του ρύθμιση.",
      shortenedAt: "Η συνομιλία συντομεύεται όταν γεμίσει το",
      learned: "Χώρος για κανόνες που έμαθε το harness",
      order: "Ποια ρύθμιση ισχύει",
      orderText:
        "Πρώτα η δική σου, μετά του έργου, μετά όσα έμαθε το harness, μετά το προφίλ του μοντέλου, και στο τέλος αυτή εδώ.",
      modelsTitle: "Μοντέλα",
      modelsAbout: "Πόσο κείμενο χωράει σε καθένα, πόσο γράφει το πολύ, και ποια ρύθμιση ισχύει.",
      noModels: "Δεν έχει ρυθμιστεί κανένα μοντέλο ακόμη.",
      window: "Χωράει",
      output: "Γράφει το πολύ",
      rule: "Ισχύει",
      rules: {
        owner: "Η δική σου ρύθμιση",
        project: "Η ρύθμιση του έργου",
        learned: "Όσα έμαθε το harness",
        stored: "Το προφίλ του μοντέλου",
        default: "Η γενική ρύθμιση",
      },
      exact: "Πόσο σωστά μετριέται",
      estimated: "Με εκτίμηση, δεν έχει μετρηθεί ακόμη",
      measured: (off: string) => `Μετρήθηκε: πέφτει έξω κατά ${off} κατά μέσο όρο`,
      nearlyExact: "Μετρήθηκε: πέφτει έξω λιγότερο από 1% κατά μέσο όρο",
      tokenizerTitle: "Μετρητής tokens",
      tokenizerAbout: "Πώς μετριούνται τα tokens για κάθε μοντέλο.",
      tokenizerNone: "Δεν υπάρχει μετρητής ακόμη.",
      anyModel: "Κάθε μοντέλο",
      methods: {
        exact: "Μετριούνται ακριβώς, με τον μετρητή του μοντέλου.",
        estimated: "Με εκτίμηση. Βγαίνουν λίγο περισσότερα, ποτέ λιγότερα.",
      },
      measureTitle: "Νέα μέτρηση",
      measureAbout:
        "Συγκρίνει τη μέτρηση κάθε μοντέλου με όσα είπε ο πάροχός του για τα αιτήματά σου ως τώρα. Δεν ρωτιέται κανένας πάροχος, και δεν κοστίζει τίποτα.",
      measure: "Μέτρησε τώρα",
      measuring: (at, of, model) => `Μετράω το ${at} από τα ${of}: ${model}`,
      measureDone: "Μετρήθηκε. Τα νέα νούμερα είναι από κάτω.",
      measureList: "Τι μετρήθηκε",
      drift: {
        counted: "Πώς μετριέται",
        learned: "Τι έμαθε",
        use: "Σε χρήση",
        worth: "Θα είχε βοηθήσει;",
        exactly: "Με το αρχείο tokenizer του μοντέλου.",
        fromLetters: "Μόνο από τα γράμματα.",
        fromLettersWrong: (percent) => `Μόνο από τα γράμματα, με μέσο λάθος ${percent}.`,
        fromPairs: "Από τα γράμματα, διορθωμένα με όσα μέτρησε ως τώρα ο πάροχος.",
        requests: (count) => `Αιτήματα ως τώρα: ${count}.`,
        wouldBe: (percent, margin) =>
          `Με όσα δείχνουν, το μέσο λάθος είναι ${percent}, και το όριο είναι ${margin} πάνω από τη μέτρηση.`,
        yes: "Ναι.",
        why: {
          exact: "Δεν χρειάζεται: το αρχείο tokenizer του μοντέλου είναι εδώ.",
          too_few: "Όχι: τα αιτήματα είναι ακόμη λίγα. Χρειάζονται τουλάχιστον 40.",
          too_soon:
            "Όχι: όλα τα αιτήματα είναι από λίγες μέρες. Χρειάζονται 8 μέρες ή 200 αιτήματα.",
          disagree: "Όχι: οι αριθμοί του παρόχου δεν συμφωνούν μεταξύ τους.",
          not_better: "Όχι: σε αιτήματα που δεν είχε δει, δεν ήταν αρκετά καλή.",
          above_bound: "Όχι: ένα αίτημα είχε περισσότερα tokens από το νέο όριο.",
          drifted: "Όχι: το μοντέλο μετράει αλλιώς από πριν, οπότε ισχύει πάλι η απλή μέτρηση.",
          refused: "Όχι: ο πάροχος αρνήθηκε ένα αίτημα που θα χωρούσε.",
          switched_off: "Όχι: είναι κλειστή.",
        },
        never: "Τις τελευταίες 30 μέρες η απλή μέτρηση δεν στάθηκε ποτέ εμπόδιο.",
        times: (count) =>
          count === 1
            ? "Μία φορά τις τελευταίες 30 μέρες η απλή μέτρηση στάθηκε εμπόδιο."
            : `${count} φορές τις τελευταίες 30 μέρες η απλή μέτρηση στάθηκε εμπόδιο.`,
        parts: (nearFull, refused, tooEarly) =>
          `Λάθος πάνω από 10% κοντά στο τέλος του παραθύρου: ${nearFull}. Άρνηση επειδή ήταν μεγάλο: ${refused}. Συνομιλία που μίκρυνε νωρίς: ${tooEarly}.`,
        switchOn: "Αυτή η γραμμή στο τερματικό την ανοίγει:",
      },
      tokens: (count: string) => `${count} tokens`,
    },
    permissions: {
      title: "Κανόνες και φάκελοι",
      about:
        "Ό,τι έχεις επιτρέψει ή αρνηθεί για πάντα. Ισχύει από εργασία σε εργασία μέχρι να το πάρεις πίσω. Εδώ απαντάς για αυτόν τον φάκελο, και τα υπόλοιπα μόνο φαίνονται. Ό,τι επιτρέπει ένας κανόνας τρέχει πάντα στο sandbox.",
      rules: "Οι κανόνες σου",
      noRules:
        "Δεν έχεις κανέναν, άρα ισχύουν οι κανόνες του προγράμματος. Σε μια ερώτηση για εντολή μπορείς να πεις ναι σε κάθε τέτοια εντολή, και τότε ο κανόνας της φαίνεται εδώ.",
      decisions: { allow: "Επιτρέπεται", ask: "Σε ρωτά", deny: "Απαγορεύεται" } as Readonly<
        Record<string, string>
      >,
      saidOn: (day: string) => `Είπες ναι σε αυτό σε μια ερώτηση, στις ${day}.`,
      byHand: "Αυτόν τον κανόνα τον έγραψες εσύ, στο config/rules.toml. Άλλαξέ τον εκεί.",
      takeBack: "Αυτή η γραμμή σε τερματικό το παίρνει πίσω:",
      folders: "Τι μπορούν να ξεκινούν οι φάκελοι των project σου",
      noFolders:
        "Δεν ρωτήθηκες ακόμα για κανέναν φάκελο. Γίνεται πριν από την πρώτη εργασία που θα ξεκινούσε τα τεστ ενός φακέλου χωρίς ερώτηση.",
      answers: { yes: "Ναι, όπως ήταν τότε", no: "Όχι: οι εργασίες γίνονται χωρίς αυτά" },
      tests: "Τεστ",
      server: (name: string) => `Server ${name}`,
      changed: "Άλλαξε από τότε. Σε ξαναρωτά",
    },
    hooks: {
      title: "Έλεγχοι (hooks)",
      about:
        "Μικρά προγράμματα που κοιτούν κάθε βήμα μιας εκτέλεσης. Ένας έλεγχος ασφάλειας μπορεί να σταματήσει ένα βήμα. Κανένας δεν τρέχει χωρίς το ναι σου. Αυτή η σελίδα μόνο τους δείχνει.",
      switchTitle: "Ο διακόπτης",
      switch: "Οι έλεγχοι είναι",
      on: "Ανοιχτοί",
      off: "Κλειστοί",
      defaultText: "Κλειστοί. Κανένας δεν τρέχει ώσπου να τους ανοίξεις.",
      cost: "Κάθε έλεγχος κάνει τα βήματά του λίγο πιο αργά. Δεν έχει μετρηθεί ακόμη πόσο.",
      back: "Ανοίγουν και κλείνουν από το τερματικό.",
      list: "Οι έλεγχοι που υπάρχουν",
      none: "Δεν υπάρχει έλεγχος ακόμη.",
      states: {
        off: "Δεν έχεις πει ναι, οπότε δεν τρέχει",
        ready: "Έχεις πει ναι. Τρέχει όσο οι έλεγχοι είναι ανοιχτοί",
        blocked: "Είχες πει ναι, αλλά τώρα σταμάτησε",
        broken: "Χαλασμένος. Δεν μπορείς να πεις ναι",
      } as Readonly<Record<string, string>>,
      runsAt: "Πότε τρέχει",
      kind: "Τι είναι",
      security: "Έλεγχος ασφάλειας: μπορεί να σταματήσει ένα βήμα",
      notSecurity: "Έλεγχος της δουλειάς",
      approve: "Για να τον διαβάσεις και να πεις ναι, γράψε αυτό στο τερματικό:",
      approveAgain: "Κοίταξέ τον ξανά. Για να πεις ναι όπως είναι τώρα, γράψε αυτό στο τερματικό:",
      problem: "Τι δεν πάει καλά",
      lately: "Τι είπε τελευταία",
      latelyOf: (name) => `Τι είπε τελευταία ο έλεγχος ${name}`,
      latelyNone: "Δεν έτρεξε τελευταία.",
      decided: {
        allow: "Το άφησε να συνεχίσει.",
        log: "Μόνο το σημείωσε.",
        modify: "Άλλαξε το βήμα.",
        ask: "Ζήτησε να ρωτηθείς.",
        deny: "Το σταμάτησε.",
      },
      ends: {
        ok: "Έτρεξε.",
        timeout: "Δεν απάντησε στην ώρα του.",
        crash: "Σταμάτησε χωρίς απάντηση.",
        invalid: "Η απάντησή του δεν μετράει.",
      },
      stopped: "Γι' αυτό το βήμα δεν έγινε.",
      notKept: "Τα λόγια του δεν υπάρχουν πια.",
      inRun: "Η εκτέλεση της",
      startsNone: "Αυτή η σελίδα δεν ξεκινά κανέναν έλεγχο.",
    },
    skills: {
      title: "Δεξιότητες",
      about:
        "Μια δεξιότητα είναι ένα κείμενο με οδηγίες για ένα είδος δουλειάς. Το μοντέλο τη διαβάζει μόνο όταν τη χρειάζεται. Από εδώ κρατάς μια δεξιότητα ή τη βάζεις στην άκρη.",
      inUse: "Σε χρήση",
      away: "Στην άκρη",
      awayAbout: "Το μοντέλο δεν τις βλέπει. Μπορείς να φέρεις πίσω όποια θέλεις.",
      none: "Δεν υπάρχει δεξιότητα ακόμη.",
      keep: "Κράτα τη",
      letGo: "Μην την κρατάς πια",
      putAway: "Στην άκρη",
      bringBack: "Φέρε την πίσω",
      keepYes: "Ναι, κράτα τη",
      letGoYes: "Ναι, μην την κρατάς",
      putAwayYes: "Ναι, βάλε τη στην άκρη",
      bringBackYes: "Ναι, φέρε την πίσω",
      keepTitle: (name: string) => `Να κρατηθεί η δεξιότητα ${name};`,
      letGoTitle: (name: string) => `Να μην κρατιέται πια η δεξιότητα ${name};`,
      putAwayTitle: (name: string) => `Να μπει στην άκρη η δεξιότητα ${name};`,
      bringBackTitle: (name: string) => `Να έρθει πίσω η δεξιότητα ${name};`,
      keepAbout: "Μένει σε χρήση, και το harness δεν τη βάζει στην άκρη μόνο του.",
      letGoAbout: "Αν μείνει καιρό χωρίς χρήση, το harness μπορεί να τη βάλει στην άκρη.",
      putAwayAbout:
        "Από την επόμενη εκτέλεση το μοντέλο δεν τη βλέπει. Το αρχείο της μένει, και μπορείς να τη φέρεις πίσω από εδώ.",
      bringBackAbout: "Το μοντέλο τη βλέπει ξανά από την επόμενη εκτέλεση.",
      putAwayDone: (name: string) => `Η δεξιότητα ${name} μπήκε στην άκρη.`,
      bringBackDone: (name: string) => `Η δεξιότητα ${name} είναι ξανά σε χρήση.`,
      kept: "Την κρατάς",
      madeBy: "Από πού ήρθε",
      state: "Κατάσταση",
      asksFor: "Τι ζητά",
      nothingAsked: "Τίποτα",
      onlyByName: "Μόνο όταν τη λες με το όνομά της",
      used: "Πόσο χρησιμοποιείται",
      notCounted: "Δεν μετριέται",
      neverUsed: "Καμία φορά",
      lastUsed: (at, times) =>
        `Τελευταία ${at}, ${times === 1 ? "μία φορά" : `${times} φορές`} συνολικά`,
      countsAbout:
        "Η χρήση των δεξιοτήτων δεν μετριέται τώρα, γιατί το harness δεν κοιτάζει τις εργασίες που τελείωσαν. Για να μετριέται από εδώ και πέρα:",
      sources: {
        installed: "Την έβαλες εσύ",
        "built-in": "Ήρθε με το harness",
        project: "Από αυτό το έργο",
      } as Readonly<Record<string, string>>,
      states: {
        new: "Νέα, δεν έχει ελεγχθεί ακόμη",
        active: "Σε χρήση",
        stale: "Δεν έχει χρησιμοποιηθεί εδώ και καιρό",
        archived: "Στην άκρη",
      } as Readonly<Record<string, string>>,
      listing: {
        title: "Τι βλέπει το μοντέλο",
        about:
          "Σε κάθε αίτημα μπαίνει μόνο μια μικρή λίστα με τα ονόματά τους. Τα υπόλοιπα διαβάζονται όταν χρειαστούν.",
        size: "Μέγεθος της λίστας",
        estimated: (tokens: string) => `${tokens} tokens, με εκτίμηση`,
        counted: (tokens: string, withProfile: string) =>
          `${tokens} tokens, μετρημένα με το ${withProfile}`,
        left: "Δεν χώρεσαν",
      },
      problems: {
        title: "Φάκελοι που δεν είναι δεξιότητα",
        about:
          "Το harness τους βρήκε και δεν μπόρεσε να τους διαβάσει. Το μοντέλο δεν τους βλέπει.",
      },
      review: "Έγκριση",
      reviewAbout: "Οι αλλαγές που περιμένουν το ναι σου είναι στη σελίδα «Έγκριση».",
      nothingRuns: "Από αυτή τη σελίδα δεν ξεκινά τίποτα.",
    },
    profiles: {
      title: "Προφίλ",
      about:
        "Ένα προφίλ λέει πώς δουλεύει καλύτερα το harness με ένα μοντέλο. Το γράφει μια μέτρηση. Μετρά ως επαληθευμένο μόνο όταν το έχει αποδείξει μια εκτέλεση.",
      model: "Μοντέλο",
      status: "Κατάσταση",
      evidence: "Απόδειξη",
      age: "Γράφτηκε",
      noEvidence: "Καμία απόδειξη ακόμη",
      unverified: "Δεν έχει επαληθευτεί",
      verified: "Επαληθευμένο",
      retired: "Δεν χρησιμοποιείται πια",
      tools: "Εργαλεία που βλέπει πάντα",
      none: "Δεν υπάρχει προφίλ ακόμη",
      noneAbout:
        "Ένα προφίλ γράφεται όταν μετράς ένα μοντέλο. Ώσπου τότε, το μοντέλο δουλεύει με προσεκτικές ρυθμίσεις.",
      notWhole: "Δεν διαβάστηκαν όλα τα προφίλ. Εδώ είναι όσα ήρθαν.",
    },
    diagnosis: {
      title: "Διάγνωση",
      about:
        "Τι έχει και τι λείπει από αυτόν τον υπολογιστή για να δουλέψει το harness. Η διάγνωση δεν αλλάζει τίποτα, δεν στέλνει κανένα κλειδί και δεν ξεκινά κανένα μοντέλο.",
      ready: "Το harness είναι έτοιμο να δουλέψει.",
      notReady: "Το harness δεν είναι έτοιμο. Κάθε έλεγχος από κάτω λέει τι λείπει.",
      answered: (time: string) => `Η απάντηση ήρθε: ${time}`,
      old: (time: string) =>
        `Αυτή η απάντηση ήρθε ${time} και μπορεί να μην ισχύει πια. Διάβασέ την ξανά.`,
      again: "Διάβασέ την ξανά",
      checks: "Έλεγχοι",
      next: "Τι να κάνεις",
      states: { ok: "Εντάξει", limited: "Με περιορισμό", missing: "Λείπει" },
      names: {
        node: "Node.js",
        git: "Git",
        kernel: "Πυρήνας",
        sandbox: "Κλειστός χώρος εντολών",
        programs: "Προγράμματα",
        home: "Φάκελος του harness",
        space: "Ελεύθερος χώρος στον δίσκο",
        measured: "Τι αντέχει ο υπολογιστής",
        switches: "Μάθηση",
        own_parts: "Τα δικά του κομμάτια",
        code: "Διακομιστές γλώσσας",
        servers: "Διακομιστές εργαλείων",
        network: "Δίκτυο",
        tokens: "Μέτρηση των tokens",
        models: "Μοντέλα",
        ability: "Αλλαγές που μπορεί να προτείνει",
        keys: "Κλειδιά",
      } as Readonly<Record<string, string>>,
      // One for each key of the doctor (packages/cli/src/doctor). The values, such as a version or a path, are in the sentence of the
      // doctor, which stands below these words when they are not the whole of it.
      sentences: {
        "node.ok": "Η έκδοση είναι αρκετά νέα.",
        "node.too_old": "Η έκδοση είναι πολύ παλιά.",
        "node.too_old.next": "Εγκατάστησε το Node.js 26 ή νεότερο.",
        "git.ok": "Είναι εγκατεστημένο.",
        "git.missing": "Δεν είναι εγκατεστημένο.",
        "git.missing.next":
          "Εγκατάστησε το Git: οι εκτελέσεις δουλεύουν σε αντίγραφο του κλάδου σου.",
        "git.late": "Δεν απάντησε σε 10 δευτερόλεπτα.",
        "git.late.next": "Ξαναδοκίμασε όταν ο υπολογιστής έχει λιγότερη δουλειά.",
        "kernel.not_built": "Δεν έχει χτιστεί.",
        "kernel.not_built.next": "Χτίσε τον με αυτή την εντολή, μέσα στον φάκελο του κώδικα.",
        "kernel.not_start": "Το πρόγραμμα του πυρήνα δεν ξεκινά.",
        "kernel.not_start.next": "Χτίσε ή εγκατάστησέ τον ξανά.",
        "kernel.late": "Το πρόγραμμα του πυρήνα δεν απάντησε σε 10 δευτερόλεπτα.",
        "kernel.late.next": "Ξαναδοκίμασε όταν ο υπολογιστής έχει λιγότερη δουλειά.",
        "kernel.older": "Απαντά ένας παλιότερος πυρήνας, από πριν ανανεωθεί το πρόγραμμα.",
        "kernel.older.next":
          "Κλείσε κάθε παράθυρο και τερματικό που δουλεύει μαζί του, και το μόνιμο πρόγραμμα. Κλείνει μόνος του μετά από μισή ώρα, και η επόμενη εντολή ξεκινά τον νέο.",
        "kernel.first_run": "Θα ξεκινήσει με την πρώτη εκτέλεση.",
        "kernel.answers": "Απαντά.",
        "sandbox.none": "Δεν υπάρχει για αυτό το σύστημα.",
        "sandbox.none.next": "Εδώ οι εντολές μιας εκτέλεσης δεν γίνονται δεκτές.",
        "sandbox.not_working": "Δεν δουλεύει.",
        "sandbox.not_working.next": "Χωρίς αυτόν, οι εντολές μιας εκτέλεσης δεν γίνονται δεκτές.",
        "sandbox.late": "Δεν απάντησε σε 10 δευτερόλεπτα.",
        "sandbox.late.next": "Ξαναδοκίμασε όταν ο υπολογιστής έχει λιγότερη δουλειά.",
        "sandbox.works":
          "Δουλεύει: οι εντολές μιας εκτέλεσης δεν έχουν δίκτυο και γράφουν μόνο μέσα στο έργο.",
        "programs.ok":
          "Οι εντολές μιας εκτέλεσης βρίσκουν τα ίδια προγράμματα με αυτό το τερματικό.",
        "programs.hidden":
          "Οι εντολές μιας εκτέλεσης δεν βρίσκουν κάποια προγράμματα που βρίσκει αυτό το τερματικό.",
        "programs.hidden.next": "Άνοιξέ τα με αυτή την εντολή.",
        "home.first_run": "Θα φτιαχτεί με την πρώτη εκτέλεση.",
        "home.not_folder": "Στη θέση του υπάρχει ένα αρχείο.",
        "home.not_folder.next": "Πήγαινε εκείνο το αρχείο αλλού.",
        "home.open_to_others": "Μπορούν να τον δουν κι άλλοι χρήστες αυτού του υπολογιστή.",
        "home.open_to_others.next": "Κλείσε τον για τους άλλους με αυτή την εντολή.",
        "home.closed":
          "Ένα κομμάτι του είναι κλειστό για το πρόγραμμα, οπότε δεν κρατά τίποτα νέο.",
        "home.closed.next": "Άνοιξέ το με αυτή την εντολή.",
        "home.above_closed":
          "Δεν υπάρχει ακόμη, και το πρόγραμμα δεν μπορεί να τον φτιάξει: ο φάκελος από πάνω του είναι κλειστός.",
        "home.above_closed.next": "Άνοιξε εκείνον τον φάκελο με αυτή την εντολή.",
        "home.no_place":
          "Δεν υπάρχει ακόμη, και το πρόγραμμα δεν μπορεί να τον φτιάξει εκεί: ο φάκελος από πάνω του δεν είναι δικός σου ή μόνο διαβάζεται.",
        "home.no_place.next": "Δώσε έναν δικό σου φάκελο με το APP_HOME.",
        "home.only_reads": "Ο δίσκος του μόνο διαβάζεται, οπότε δεν κρατά τίποτα νέο.",
        "home.only_reads.next": "Κάνε τον δίσκο να γράφεται ξανά.",
        "home.private": "Είναι μόνο για σένα.",
        "space.ok": "Φτάνει.",
        "space.low": "Είναι λίγος.",
        "space.low.next": "Κάνε χώρο: το ledger και τα αντίγραφα των έργων θέλουν μερικά GB.",
        "measured.none": "Δεν έχει μετρηθεί, οπότε ισχύουν προσεκτικά νούμερα.",
        "measured.none.next": "Μέτρησέ τον με αυτή την εντολή. Θέλει λιγότερο από ένα λεπτό.",
        "measured.damaged": "Η μέτρηση έχει χαλάσει, οπότε ισχύουν προσεκτικά νούμερα.",
        "measured.damaged.next": "Μέτρησέ τον ξανά με αυτή την εντολή.",
        "measured.old_system":
          "Μετρήθηκε πριν αλλάξει έκδοση το σύστημα, οπότε ισχύουν προσεκτικά νούμερα.",
        "measured.old_system.next": "Μέτρησέ τον ξανά με αυτή την εντολή.",
        "measured.other_computer":
          "Η μέτρηση έγινε σε άλλον υπολογιστή, οπότε ισχύουν προσεκτικά νούμερα.",
        "measured.other_computer.next": "Μέτρησέ τον ξανά με αυτή την εντολή.",
        "measured.clock": "Η μέτρηση έχει ημερομηνία στο μέλλον, γιατί άλλαξε το ρολόι.",
        "measured.clock.next": "Μέτρησέ τον ξανά με αυτή την εντολή.",
        "measured.old": "Η μέτρηση είναι παλιά.",
        "measured.old.next": "Μέτρησέ τον ξανά με αυτή την εντολή.",
        "measured.ok": "Έχει μετρηθεί.",
        "switches.off_first": "Κλειστή, ώσπου να την ανοίξεις.",
        "switches.fault": "Όλα είναι κλειστά, γιατί το αρχείο με τους διακόπτες έχει χαλάσει.",
        "switches.fault.next": "Διόρθωσε ή σβήσε αυτό το αρχείο.",
        "switches.on_off": "Αυτό λένε τώρα οι διακόπτες.",
        "own_parts.none": "Τίποτα δεν έχει αλλάξει ακόμη.",
        "own_parts.in_order": "Είναι σε τάξη.",
        "own_parts.missing":
          "Τα αρχεία κάποιου κομματιού που είναι σε χρήση έχουν χαθεί, οπότε οι εργασίες συνεχίζουν χωρίς αυτό.",
        "own_parts.missing.next":
          "Βάλε πίσω τον φάκελό του από δικό σου αντίγραφο, ή αναίρεσε την αλλαγή με αυτή την εντολή.",
        "own_parts.kept":
          "Τα αρχεία κάποιου κομματιού που είναι σε χρήση έχουν χαθεί, αλλά η αποθήκη έχει κρατήσει αντίγραφο.",
        "own_parts.kept.next": "Φέρε τα πίσω με αυτή την εντολή.",
        "own_parts.trouble": "Κάποιο κομμάτι έχει πρόβλημα.",
        "own_parts.trouble.next": "Δες τις αλλαγές με αυτές τις εντολές.",
        "code.wrong":
          "Το config/code.json δεν μετράει, οπότε κανένας διακομιστής γλώσσας δεν κοιτά τις αλλαγές.",
        "code.folder":
          "Το config/code.json δεν μετράει, γιατί ο φάκελός του είναι σύνδεσμος, είναι άλλου ή τον αλλάζουν και άλλοι.",
        "code.folder.next":
          "Βάλε εκεί έναν δικό σου φάκελο που δεν τον αλλάζει κανείς άλλος (chmod go-w).",
        "code.wrong.next": "Διόρθωσε αυτό το αρχείο στον φάκελο της εφαρμογής, ή βγάλ' το.",
        "servers.npx":
          "Το npx κοιτά πρώτα μέσα στο έργο, άρα αρχεία ενός έργου μπορούν να ορίσουν ποιο πρόγραμμα ξεκινά.",
        "servers.npx.next":
          "Γράψε --prefix=/ αμέσως μετά το npx ή το npm στο config/mcp.json, εκτός αν ο διακομιστής χρειάζεται πακέτο ή αποθετήριο πακέτων του έργου.",
        "network.wrong":
          "Οι ρυθμίσεις για το δίκτυο έχουν λάθος. Ως τότε δεν ρωτιέται κανένας πάροχος αλλού, καμία σελίδα, καμία αναζήτηση και κανένας διακομιστής εργαλείων αλλού.",
        "network.wrong.next":
          "Διόρθωσε το config/network.json στον φάκελο της εφαρμογής, ή βγάλ' το.",
        "network.proxy":
          "Πάροχοι, σελίδες, αναζητήσεις, το ραντάρ και οι διακομιστές εργαλείων με διεύθυνση περνούν από τον διαμεσολαβητή (proxy) σου.",
        "network.password":
          "Οι ερωτήσεις προς παρόχους περνούν από τον διαμεσολαβητή (proxy) σου με τον κωδικό του. Σελίδες, αναζητήσεις, το ραντάρ και οι διακομιστές εργαλείων χωρίς σύνδεση όχι, γιατί τον κωδικό τον έχει μόνο ο πυρήνας.",
        "network.key":
          "Ο διαμεσολαβητής (proxy) σου θέλει κωδικό, και το κλειδί που ονομάζει το password_key δεν είναι αποθηκευμένο. Ως τότε κανένας πάροχος αλλού δεν ρωτιέται.",
        "network.key.next": "Αποθήκευσε το κλειδί με αυτή την εντολή, με το ίδιο όνομα.",
        "network.environment":
          "Το περιβάλλον ορίζει έναν διαμεσολαβητή (proxy), και δεν χρησιμοποιείται.",
        "network.environment.next":
          'Αν τον χρειάζεσαι, γράψε {"proxy": "http://HOST:PORT"} στο config/network.json του φακέλου της εφαρμογής.',
        "network.certificates": "Τα πιστοποιητικά της εταιρείας σου μετράνε μαζί με τα άλλα.",
        "models.chosen": "Έχεις διαλέξει μοντέλο.",
        "models.none_chosen": "Υπάρχουν μοντέλα, αλλά δεν έχεις διαλέξει ποιο θα δουλεύει.",
        "models.none_chosen.next": "Διάλεξε ένα με αυτή την εντολή.",
        "models.none": "Δεν έχει ρυθμιστεί κανένα.",
        "models.none.next": "Αυτή η δοκιμή δεν χρειάζεται μοντέλο.",
        "models.no_server":
          "Δεν έχει ρυθμιστεί κανένα, και κανένας διακομιστής μοντέλων δεν απαντά σε αυτόν τον υπολογιστή.",
        "models.no_server.next": "Ξεκίνα έναν διακομιστή μοντέλων, και μετά γράψε αυτή την εντολή.",
        "models.server_answers":
          "Δεν έχει ρυθμιστεί κανένα, αλλά ένας διακομιστής μοντέλων απαντά σε αυτόν τον υπολογιστή.",
        "models.server_answers.next": "Πρόσθεσέ τον με αυτή την εντολή.",
        "ability.no_model": "Δεν έχεις διαλέξει μοντέλο, οπότε κανένα δεν προτείνει αλλαγές.",
        "ability.not_looked": "Δεν κοιτάχτηκε.",
        "ability.unmeasured": "Καμία: κανείς δεν έχει μετρήσει το μοντέλο.",
        "ability.unmeasured.next": "Μέτρησέ το με αυτή την εντολή. Στέλνει πραγματικά αιτήματα.",
        "ability.measured": "Το μοντέλο έχει μετρηθεί.",
        "ability.level": "Η μέτρηση του μοντέλου δεν αρκεί, ή δεν ισχύει πια.",
        "ability.level.next": "Μέτρησέ το με αυτή την εντολή. Στέλνει πραγματικά αιτήματα.",
        "tokens.worth_it":
          "Η απλή μέτρηση στάθηκε εμπόδιο τις τελευταίες 30 μέρες, και η καλύτερη είναι κλειστή.",
        "tokens.worth_it.next": "Δες με αυτή την εντολή τι έμαθε και αν αξίζει να την ανοίξεις.",
        "keys.none_needed": "Κανένας πάροχος δεν χρειάζεται κλειδί.",
        "keys.none_stored": "Δεν έχει αποθηκευτεί κανένα ακόμη.",
        "keys.none_stored.next": "Αποθήκευσε ένα με αυτή την εντολή.",
        "keys.stored": "Υπάρχουν όσα χρειάζονται.",
        "keys.missing": "Κάποιο λείπει.",
        "keys.missing.next": "Αποθήκευσέ το με αυτή την εντολή.",
      } as Readonly<Record<string, string>>,
      failed: "Αυτός ο έλεγχος δεν τελείωσε.",
      failedNext: "Διάβασε το μήνυμα.",
    },
    jobs: {
      title: "Προγραμματισμένες δουλειές",
      about:
        "Μια δουλειά έχει ώρα: λέει κάτι ή δουλεύει πάνω σε κάτι, όποτε της πεις. Εδώ βλέπεις κάθε δουλειά, τη σταματάς για λίγο ή ζητάς μία εκτέλεση. Μια νέα δουλειά αποθηκεύεται μόνο αφού δεις τις επόμενες φορές της και πεις ναι.",
      noScheduler: {
        title: "Τίποτα δεν ξεκινά μόνο του τώρα",
        about:
          "Το συνεχές πρόγραμμα δεν τρέχει, και αυτό ξεκινά τις δουλειές στην ώρα τους. Όσα αποθηκεύεις εδώ μένουν. Ξεκίνα το στο τερματικό:",
      },
      runsLine:
        "Οι εκτελέσεις στο παρασκήνιο είναι κάτι άλλο: κάθε εκτέλεση έχει τη δική της σελίδα, και από εδώ ανοίγεις την τελευταία κάθε δουλειάς.",
      none: "Δεν υπάρχει ακόμη προγραμματισμένη δουλειά.",
      listTitle: "Δουλειές",
      states: {
        active: "Ενεργή",
        paused: "Σε παύση",
        over: "Τελείωσε",
        unreadable: "Αυτή η δουλειά δεν διαβάζεται",
      },
      clock: (zone) => `με την ώρα ${zone}`,
      more: "Δείξε κι άλλες δουλειές",
      due: (since) => `Έπρεπε να ξεκινήσει ${since}, και δεν ξεκίνησε ακόμη.`,
      next: "Επόμενες φορές",
      nextNone: "Τώρα δεν υπάρχει καμία.",
      last: "Τελευταία εκτέλεση",
      lastNone: "Καμία εκτέλεση ακόμη.",
      openRun: "Άνοιγμα της εκτέλεσης",
      missed: (count: number) => (count === 1 ? "Χάθηκε 1 φορά" : `Χάθηκαν ${count} φορές`),
      missedMore: "Χάθηκαν τουλάχιστον 100 φορές",
      missedAbout:
        "Φορές που η δουλειά δεν έτρεξε, γιατί τίποτα δεν ήταν εκεί για να την ξεκινήσει.",
      history: "Ιστορικό",
      statuses: {
        running: "Τρέχει",
        succeeded: "Τελείωσε",
        failed: "Απέτυχε",
        cancelled: "Ακυρώθηκε",
        skipped_pressure: "Δεν έτρεξε: ο υπολογιστής είχε πολλή δουλειά",
        skipped_quiet: "Δεν έτρεξε: ήταν ώρα ησυχίας",
        skipped_missed: "Χάθηκε και δεν έτρεξε",
      } as Readonly<Record<string, string>>,
      failures: (count: number) =>
        count === 1 ? "Απέτυχε την τελευταία φορά" : `Απέτυχε ${count} φορές στη σειρά`,
      rights: "Τι επιτρέπεται να κάνει",
      rightsNone: "Δεν έχει δικά της δικαιώματα.",
      rightsHeld: "Οι εκτελέσεις της δεν μπορούν τίποτα άλλο.",
      pausedBy: "Δεν ξεκινά τίποτα ώσπου να τη συνεχίσεις.",
      rightNames: {
        fs_read: (scopes: string) => `Ανάγνωση αρχείων στο ${scopes}`,
        fs_write: (scopes: string) => `Αλλαγή αρχείων στο ${scopes}`,
        process_exec: (scopes: string) => `Εκκίνηση προγραμμάτων: ${scopes}`,
        network_connect: (scopes: string) => `Σύνδεση με ${scopes}`,
        secret_use: (scopes: string) => `Χρήση μυστικού: ${scopes}`,
        memory_read: (scopes: string) => `Ανάγνωση της μνήμης: ${scopes}`,
        memory_write: (scopes: string) => `Αλλαγή της μνήμης: ${scopes}`,
        session_read: (scopes: string) => `Ανάγνωση συνομιλιών: ${scopes}`,
        ledger_read: (scopes: string) => `Ανάγνωση του ledger: ${scopes}`,
        gateway_send: (scopes: string) => `Αποστολή μηνυμάτων: ${scopes}`,
        cron_register: (scopes: string) => `Δημιουργία άλλων δουλειών: ${scopes}`,
        screen_capture: (scopes: string) => `Εικόνα της οθόνης: ${scopes}`,
        microphone_record: (scopes: string) => `Εγγραφή από το μικρόφωνο: ${scopes}`,
        browser_control: (scopes: string) => `Χειρισμός του browser: ${scopes}`,
        container_run: (scopes: string) => `Εκκίνηση containers: ${scopes}`,
        remote_shell: (scopes: string) => `Εντολές σε άλλον υπολογιστή: ${scopes}`,
        ui_panel: (scopes: string) => `Εμφάνιση πίνακα: ${scopes}`,
        model_call: (scopes: string) => `Κλήση μοντέλου: ${scopes}`,
      } as Readonly<Record<string, (scopes: string) => string>>,
      startNow: "Ξεκίνα τώρα",
      startTitle: (name: string) => `Να ξεκινήσει τώρα η «${name}»;`,
      startAbout:
        "Ζητάς μία εκτέλεση. Ξεκινά μόλις η δουλειά είναι ελεύθερη. Αν πατήσεις ξανά πριν από αυτό, ζητάς την ίδια.",
      startYes: "Ναι, ξεκίνα την τώρα",
      asked: (since: string) =>
        `Έχει ζητηθεί εκτέλεση από: ${since}. Ξεκινά μόλις η δουλειά είναι ελεύθερη.`,
      startPaused: "Για να ζητήσεις εκτέλεση, συνέχισέ την πρώτα.",
      pause: "Παύση",
      pauseTitle: (name: string) => `Να μπει σε παύση η «${name}»;`,
      pauseAbout: "Δεν ξεκινά τίποτα ώσπου να τη συνεχίσεις. Ό,τι τρέχει τώρα, τελειώνει.",
      pauseYes: "Ναι, βάλε την σε παύση",
      resume: "Συνέχιση",
      resumeTitle: (name: string) => `Να συνεχίσει η «${name}»;`,
      resumeAbout: "Συνεχίζει από τώρα. Οι φορές που πέρασαν όσο ήταν σε παύση δεν τρέχουν.",
      resumeYes: "Ναι, συνέχισέ την",
      newJob: "Νέα δουλειά",
      newAbout:
        "Πρώτα βλέπεις πότε θα τρέχει, και μετά λες ναι. Πριν από το ναι δεν αποθηκεύεται τίποτα.",
      name: "Όνομα",
      nameHint: "Μία γραμμή, το πολύ 64 χαρακτήρες.",
      noName: "Γράψε ένα όνομα.",
      when: "Πότε",
      noWhen: "Γράψε πότε.",
      whenHint:
        "Με λόγια, στα ελληνικά ή στα αγγλικά. Για παράδειγμα: κάθε Δευτέρα στις 9, τις καθημερινές στις 8 και μισή, σε 20 λεπτά. Ή το όνομα ενός συμβάντος: όταν συμβεί calendar_changed.",
      what: "Τι λέει η δουλειά",
      noWhat: "Γράψε τι θα λέει.",
      whatHint: "Λέει ακριβώς αυτό. Δεν ρωτά κανένα μοντέλο.",
      zone: "Ζώνη ώρας",
      zoneHint:
        "Όλες οι ώρες είναι με το ρολόι αυτής της ζώνης. Στην αρχή έχει τη ζώνη του browser σου.",
      zoneWrong: "Αυτή δεν είναι ζώνη ώρας. Μια ζώνη είναι, για παράδειγμα, η Europe/Athens.",
      look: "Δες τις επόμενες φορές",
      before: "Πριν πεις ναι",
      schedule: "Πρόγραμμα",
      saveOpen: "Αποθήκευσε τη δουλειά",
      saveTitle: "Να αποθηκευτεί η δουλειά;",
      saveAbout:
        "Η δουλειά αποθηκεύεται με τις φορές που βλέπεις εδώ. Αν αλλάξουν πριν πεις ναι, δεν αποθηκεύεται τίποτα και τις βλέπεις ξανά.",
      saveYes: "Ναι, αποθήκευσε τη δουλειά",
      saved: "Αποθηκεύτηκε. Η δουλειά είναι στη λίστα.",
    },
    devices: {
      title: "Συσκευές",
      about:
        "Τα τηλέφωνα που είναι συνδεδεμένα με αυτόν τον υπολογιστή. Ένα τηλέφωνο βλέπει και απαντά μόνο όσα επιτρέπει η σύνδεσή του, και εδώ μπορείς να την ανακαλέσεις.",
      listTitle: "Συνδεδεμένες συσκευές",
      none: "Δεν είναι συνδεδεμένη συσκευή με αυτόν τον υπολογιστή.",
      acts: "Μπορεί να απαντά για σένα",
      noPhone:
        "Επιτρέπεται να απαντά για σένα, αλλά δεν έχει συνδεθεί ακόμη τηλέφωνο με το WhatsApp",
      reads: "Μόνο διαβάζει",
      paired: (time: string) => `Συνδέθηκε ${time}`,
      withdraw: "Ανάκληση",
      withdrawTitle: (name: string) => `Ανάκληση της «${name}»;`,
      withdrawAbout:
        "Η συσκευή δεν βλέπει τίποτα άλλο και δεν απαντά τίποτα από εδώ και πέρα, μέσα σε λίγα δευτερόλεπτα. Μπορεί να συνδεθεί ξανά με νέο κωδικό.",
      withdrawYes: "Ναι, ανάκληση",
      withdrawn: (name: string) => `Η «${name}» ανακλήθηκε.`,
      pairTitle: "Σύνδεση τηλεφώνου",
      pairAbout:
        "Η σελίδα φτιάχνει μια εικόνα για την κάμερα του τηλεφώνου, και τέσσερις λέξεις για όποιον τις γράφει. Ισχύουν μία φορά, και για δύο λεπτά.",
      acting: "Να απαντά για μένα",
      actingAbout:
        "Ανενεργό: το τηλέφωνο μόνο διαβάζει. Δεν απαντά σε ερωτήσεις αν δεν το ενεργοποιήσεις.",
      make: "Φτιάξε τις λέξεις",
      scan: "Στρέψε την κάμερα του τηλεφώνου σε αυτή την εικόνα και άνοιξε τη διεύθυνση που βρίσκει.",
      picture: "Εικόνα για την κάμερα του τηλεφώνου, με τη διεύθυνση και τις τέσσερις λέξεις",
      orOpen: "Ή άνοιξε αυτή τη διεύθυνση στο τηλέφωνο:",
      wordsOnce: "Γράψε αυτές τις λέξεις στο τηλέφωνο. Εμφανίζονται μία φορά.",
      wordsOver: "Ο χρόνος αυτών των λέξεων τελείωσε. Φτιάξε νέες.",
      until: (time: string) => `Ισχύουν μέχρι ${time}.`,
      pairedNow: "Ένα τηλέφωνο συνδέθηκε. Οι λέξεις του έφυγαν, και η λίστα το δείχνει.",
      noHome:
        "Για να συνδέσεις τηλέφωνο, ο διακομιστής χρειάζεται διεύθυνση στο σπιτικό σου δίκτυο. Ξεκίνα τον με την επιλογή του σπιτικού δικτύου: web --home-lan ADDR --cert FILE --key FILE. Το ADDR είναι μία ιδιωτική διεύθυνση αυτού του υπολογιστή.",
      refresh: "Κοίταξε ξανά",
    },
    channels: {
      title: "Κανάλια και webhooks",
      about:
        "Από πού φτάνουν μηνύματα σε αυτόν τον υπολογιστή: από τα τηλέφωνα που συνδέεις, και από άλλα προγράμματα μέσα από webhooks.",
      whatsapp: "WhatsApp",
      phones: "Τηλέφωνα",
      phonesNone: "Κανένα τηλέφωνο δεν είναι συνδεδεμένο με αυτόν τον υπολογιστή.",
      phonesAbout:
        "Ένα συνδεδεμένο τηλέφωνο δείχνει τι κάνει το harness. Εσύ διαλέγεις αν θα μπορεί και να απαντά στις ερωτήσεις του για σένα.",
      acts: "Μπορεί να απαντά για σένα",
      reads: "Μόνο διαβάζει",
      paired: (time: string) => `Συνδέθηκε ${time}`,
      takeAway: "Αποσύνδεση",
      takeTitle: (name: string) => `Να αποσυνδεθεί το «${name}»;`,
      takeAbout:
        "Από τώρα το τηλέφωνο δεν βλέπει και δεν απαντά τίποτα. Μπορείς να το συνδέσεις ξανά.",
      takeYes: "Ναι, αποσύνδεσέ το",
      taken: (name: string) => `Το ${name} αποσυνδέθηκε.`,
      pair: "Σύνδεση τηλεφώνου",
      pairAbout:
        "Τις λέξεις που συνδέουν ένα τηλέφωνο τις φτιάχνεις στη σελίδα Συσκευές, που δείχνει και τα τηλέφωνα που είναι ήδη συνδεδεμένα.",
      pairLink: "Άνοιξε τις Συσκευές για να συνδέσεις τηλέφωνο",
      again: "Έλεγξε ξανά τα τηλέφωνα",
      webhooks: "Webhooks",
      webhooksNone: "Δεν υπάρχει webhook ακόμη.",
      webhooksAbout:
        "Ένα webhook είναι μια διεύθυνση όπου ένα άλλο πρόγραμμα αφήνει ένα μήνυμα. Όποιο μήνυμα δεν έχει τον σωστό κωδικό δεν γίνεται δεκτό.",
      address: "Διεύθυνση",
      event: "Συμβάν",
      starts: "Ξεκινά",
      startsNone: (event: string) =>
        `Καμία δουλειά ακόμη. Στη σελίδα «Προγραμματισμένες δουλειές» γράψε ως ώρα: όταν συμβεί ${event}`,
      secret: "Κωδικός",
      secretSet: "Υπάρχει",
      secretNotSet: "Δεν υπάρχει, οπότε κανένα μήνυμα δεν γίνεται δεκτό",
      waiting: (count: number) =>
        count === 1 ? "1 μήνυμα περιμένει" : `${count} μηνύματα περιμένουν`,
      add: "Νέο webhook",
      addAbout: "Από τη στιγμή που το προσθέτεις, η διεύθυνσή του δέχεται μηνύματα.",
      name: "Όνομα",
      nameHint: "Έως 40 μικρά λατινικά γράμματα, ψηφία και παύλες. Αρχίζει με γράμμα.",
      nameTaken:
        "Υπάρχει ήδη webhook με αυτό το όνομα. Διάλεξε άλλο όνομα, ή άνοιξε τον διακόπτη για να μπει στη θέση του παλιού.",
      eventHint: "Έως 64 μικρά λατινικά γράμματα, ψηφία και _. Αρχίζει με γράμμα.",
      secretLabel: "Κωδικός (προαιρετικά)",
      secretHint:
        "Άφησέ το κενό και το harness φτιάχνει έναν. Φαίνεται μία φορά, αφού προσθέσεις το webhook.",
      secretForm: "Ο κωδικός αρχίζει με whsec_ και συνεχίζει σε base64, για 24 έως 64 bytes.",
      replace: "Να μπει στη θέση του παλιού",
      replaceAbout:
        "Ανοιχτό: το παλιό webhook με αυτό το όνομα παίρνει το νέο συμβάν και τον νέο κωδικό. Ο παλιός κωδικός δεν ισχύει πια.",
      addButton: "Πρόσθεσε το webhook",
      added: "Προστέθηκε. Ο κωδικός του φαίνεται πιο κάτω, μόνο μία φορά.",
      addedOwn: "Προστέθηκε, με τον κωδικό που έδωσες.",
      shownOnce: "Αντίγραψέ τον τώρα. Δεν θα φανεί ξανά.",
      webhookTitle: (name: string) => `Να σβηστεί το webhook «${name}»;`,
      webhookAbout: "Από τώρα δεν δέχεται μηνύματα, και ο κωδικός του σβήνεται.",
      webhookTake: "Σβήσε το",
      webhookYes: "Ναι, σβήσε το",
      webhookTaken: (name: string) => `Το webhook ${name} σβήστηκε.`,
    },
    background: {
      title: "Εντολές στο παρασκήνιο",
      about:
        "Μια εκτέλεση μπορεί να αφήσει μια εντολή να δουλεύει και να συνεχίσει. Η εντολή σταματά μαζί με το harness, και το τέλος της το μαθαίνει η συνομιλία που την ξεκίνησε.",
      none: "Καμία εντολή δεν έτρεξε στο παρασκήνιο.",
      states: { running: "Τρέχει", lost: "Χάθηκε: το harness σταμάτησε όσο έτρεχε" },
      ends: {
        exited: "Τελείωσε",
        signal: "Την τερμάτισε άλλο πρόγραμμα",
        deadline: "Σταμάτησε: τελείωσε ο χρόνος της",
        output_limit: "Σταμάτησε: τύπωσε πάρα πολλά",
        stopped: "Σταμάτησε",
      },
      code: (code) => `κωδικός εξόδου ${code}`,
      began: (time) => `Ξεκίνησε ${time}`,
      printed: (size) => `Τύπωσε ${size}`,
      run: "Άνοιξε την εκτέλεση που την ξεκίνησε",
      read: "Για να διαβάσεις τι τύπωσε, ή για να τη σταματήσεις, χρησιμοποίησε το τερματικό:",
    },
    whatsapp: {
      risk: "Χρησιμοποιεί πρόγραμμα που δεν είναι της WhatsApp. Η WhatsApp μπορεί να περιορίσει τον λογαριασμό όποιου το κάνει.",
      turnOn: "Χρήση του WhatsApp",
      turnOnAbout:
        "Γράφεις στον εαυτό σου, και το harness απαντά σε εκείνη τη συνομιλία. Κανείς άλλος δεν μπορεί να του μιλήσει. Όσο είναι κλειστό, τίποτα δεν συνδέεται.",
      states: {
        off: "Κλειστό",
        notPaired: "Ανοιχτό, και δεν έχει συνδεθεί ακόμη με το τηλέφωνό σου",
        waiting:
          "Έχει συνδεθεί με το τηλέφωνό σου, αλλά τώρα δεν έχει γραμμή. Τη γραμμή την ανοίγει το μόνιμο πρόγραμμα",
        connected: "Συνδεδεμένο",
      },
      numbers: "Αριθμοί τηλεφώνου",
      given: "Έχουν δοθεί",
      notGiven: "Δεν έχουν δοθεί ακόμη",
      numbersWrong: "Το αρχείο με τους αριθμούς δεν είναι σωστό:",
      library: "Το πρόγραμμα για το WhatsApp",
      libraries: {
        installed: "Εγκατεστημένο",
        not_installed: "Δεν είναι εγκατεστημένο",
        not_safe: "Βρίσκεται σε μέρος που δεν είναι ασφαλές, οπότε δεν χρησιμοποιείται",
        not_checked: "Δεν το κοίταξε κανείς, γιατί το WhatsApp είναι κλειστό",
      },
      approvals: "Ερωτήσεις του harness",
      answers: "Μπορείς να τις απαντάς στο WhatsApp",
      answersNot: "Τις απαντάς σε αυτόν τον υπολογιστή",
      waits: "Μηνύματα που περιμένουν να σταλούν",
      first: {
        on: "Για να συνδέσεις το τηλέφωνό σου, άνοιξε πρώτα το WhatsApp.",
        library:
          "Για να συνδέσεις το τηλέφωνό σου, εγκατάστησε πρώτα το πρόγραμμα. Γράψε αυτό στο τερματικό:",
      },
      pair: "Σύνδεσε το τηλέφωνό μου",
      pairTitle: "Να συνδεθεί το τηλέφωνό σου με αυτόν τον υπολογιστή;",
      pairAbout:
        "Ο υπολογιστής γίνεται μία ακόμη συσκευή του λογαριασμού σου στο WhatsApp, όπως το WhatsApp Web. Από τότε μπορεί να διαβάζει τα μηνύματά σου, και το harness χρησιμοποιεί μόνο τη συνομιλία με τον εαυτό σου.",
      pairYes: "Σύνδεσέ το",
      codeComes: "Ο κωδικός έρχεται.",
      scan: "Στο τηλέφωνο άνοιξε το WhatsApp, Συνδεδεμένες συσκευές, Σύνδεση συσκευής, και στρέψε την κάμερα εδώ.",
      picture: "Ο κωδικός που διαβάζει το τηλέφωνό σου",
      until: (time: string) =>
        `Η σύνδεση σταματά στις ${time}, αν ως τότε δεν έχει διαβάσει κανένα τηλέφωνο τον κωδικό.`,
      stop: "Σταμάτα τη σύνδεση",
      ends: {
        paired: "Το τηλέφωνό σου συνδέθηκε.",
        refused: "Η WhatsApp δεν δέχτηκε τη σύνδεση. Δεν έμεινε τίποτα από αυτήν.",
        timeout:
          "Κανένα τηλέφωνο δεν διάβασε έγκαιρα τον κωδικό. Δεν έμεινε τίποτα από τη σύνδεση.",
        stopped: "Η σύνδεση σταμάτησε. Δεν έμεινε τίποτα από αυτήν.",
        busy: "Μια άλλη σύνδεση είναι σε εξέλιξη σε αυτόν τον υπολογιστή, σε ένα τερματικό ή από άλλη σελίδα. Σταμάτησέ την εκεί, ή περίμενε: τελειώνει μόνη της σε λίγα λεπτά.",
        failed: "Η σύνδεση δεν μπόρεσε να αρχίσει. Δοκίμασέ την στο τερματικό, που λέει γιατί.",
      },
      removeAbout:
        "Για να βγει πάλι αυτός ο υπολογιστής από τον λογαριασμό σου, γράψε στο τερματικό:",
    },
    voice: {
      title: "Φωνή",
      about:
        "Μπορείς να στέλνεις φωνητικά μηνύματα και να ακούς τις απαντήσεις. Όλα μένουν σε αυτόν τον υπολογιστή, με προγράμματα και μοντέλα που έβαλες εσύ.",
      switches: "Διακόπτες",
      hear: "Να καταλαβαίνει ηχητικά μηνύματα",
      hearAbout:
        "Ένα ηχητικό μήνυμα από το τηλέφωνο ή από το WhatsApp γίνεται λέξεις, και το ίδιο ένα αρχείο ήχου που διαβάζει μια εργασία. Όσο είναι κλειστό, σου ζητά να γράψεις.",
      speak: "Να διαβάζει δυνατά τις απαντήσεις",
      speakAbout:
        "Μια απάντηση γίνεται ήχος όταν το πατήσεις, και στο WhatsApp όταν έχεις στείλει ηχητικό μήνυμα.",
      hearing: "Ακούει",
      hearingAbout:
        "Κάνει κείμενο ό,τι λες. Χρησιμοποιείται το πρώτο πρόγραμμα της λίστας που υπάρχει εδώ.",
      none: "Δεν έχει ρυθμιστεί πρόγραμμα που ακούει.",
      noneHow:
        'Γράψε ένα στο config/voice.json, στον φάκελο του harness, για παράδειγμα {"hearing": [{"kind": "whisper.cpp", "model": "/models/ggml-small.bin"}]}. Μετά θα φαίνεται εδώ.',
      speaking: "Μιλά",
      speakingAbout:
        "Διαβάζει μια απάντηση δυνατά. Κάθε γλώσσα τη μιλά το πρώτο πρόγραμμα της λίστας που έχει φωνή γι' αυτήν.",
      el: "Ελληνικά",
      en: "Αγγλικά",
      speaks: (language: string) => `${language}: υπάρχει.`,
      speaksBy: (language: string, name: string) => `${language}: ${name}`,
      speaksNone: (language: string) => `${language}: κανένα πρόγραμμα δεν τα μιλά ακόμη.`,
      present: "Υπάρχει.",
      missing: (sentence: string) => `Λείπει: ${sentence}`,
      checked: "Πριν τρέξει, ελέγχεται ότι το αρχείο του μοντέλου δεν άλλαξε.",
      notChecked:
        "Δεν ελέγχεται αν άλλαξε το αρχείο του μοντέλου: δεν έχει γραφτεί το αποτύπωμά του.",
      license: (name: string) => `Άδεια χρήσης: ${name}`,
      sound: "Ήχος και κλειστός χώρος",
      soundAbout:
        "Κάθε πρόγραμμα ήχου τρέχει σε κλειστό χώρο, χωρίς δίκτυο. Τα φωνητικά μηνύματα από εφαρμογές όπως το Telegram χρειάζονται το ffmpeg.",
      ffmpegYes: "Το ffmpeg υπάρχει, οπότε αυτά τα μηνύματα διαβάζονται.",
      ffmpegNo:
        "Το ffmpeg λείπει, οπότε αυτά τα μηνύματα δεν διαβάζονται. Ένα αρχείο WAV διαβάζεται.",
      wall: (name: string) => `Κλειστός χώρος: ${name}.`,
      speedTitle: "Ταχύτητα",
      speedNone: "Δεν υπάρχει ακόμη ρύθμιση για την ταχύτητα της ομιλίας.",
      test: "Δοκιμή της φωνής",
      testAbout: "Αυτή η σελίδα δεν ανοίγει το μικρόφωνο και δεν παίζει ήχο.",
      testSentence: "Καλημέρα. Αυτή είναι η φωνή που σου διαβάζει τις απαντήσεις.",
      testHear: "Άκουσέ το",
      testNone: "Δεν μπορείς να ακούσεις μια δοκιμή από εδώ:",
    },
    persona: {
      title: "Περσόνα",
      about:
        "Πώς θέλεις να σου μιλά το harness: με τι τόνο, και στον ενικό ή στον πληθυντικό. Δεν δίνει κανένα δικαίωμα: οι κανόνες, οι άδειες και τα εργαλεία μένουν ίδια.",
      readsNote:
        "Η αλλαγή ισχύει από την επόμενη εκτέλεσή σου. Μια εκτέλεση διαβάζει το κείμενο μία φορά, όταν αρχίζει, και το κρατά ως το τέλος. Οι προγραμματισμένες δουλειές, οι βοηθοί και οι δοκιμές δεν το παίρνουν.",
      text: "Η περσόνα σου",
      textHint:
        "Απλό κείμενο, σε όποια γλώσσα θέλεις. Το πολύ 1.000 tokens: περίπου 140 λέξεις στα ελληνικά ή 400 στα αγγλικά χωράνε πάντα.",
      editTitle: "Το κείμενό σου",
      removed: "Αφαιρείται",
      added: "Προστίθεται",
      counting: "Μετράω…",
      countNone: "Τα tokens δεν μπορούν να μετρηθούν τώρα, γι' αυτό το κείμενο δεν αποθηκεύεται.",
      count: (tokens: string, limit: string) => `${tokens} tokens από ${limit}`,
      countEstimate:
        "Είναι εκτίμηση, και είναι προσεκτική: δεν υπάρχει εδώ tokenizer για το μοντέλο σου. Ο πραγματικός αριθμός είναι συνήθως μικρότερος.",
      over: (tokens: string, limit: string) =>
        `${tokens} tokens από ${limit}: είναι πολύ μεγάλο. Κόψε κάτι πριν το αποθηκεύσεις.`,
      tooLong: "Το κείμενο είναι τόσο μεγάλο που δεν μετριέται. Κόψε κάτι πριν το αποθηκεύσεις.",
      diffTitle: "Τι αλλάζει",
      diffNone: "Δεν αλλάζει τίποτα.",
      save: "Αποθήκευσε την περσόνα",
      saveTitle: "Να αποθηκευτεί αυτή η περσόνα;",
      saveAbout:
        "Η προηγούμενη έκδοση κρατιέται δίπλα στο αρχείο, για να μπορείς να τη φέρεις πίσω.",
      saveYes: "Ναι, αποθήκευσέ την",
      saved: "Αποθηκεύτηκε. Η προηγούμενη έκδοση κρατήθηκε.",
      wentBack: "Έγινε. Ισχύει πάλι η προηγούμενη έκδοση.",
      readAgain: "Διάβασε ξανά το κείμενο που ισχύει",
      back: "Φέρε πίσω την προηγούμενη έκδοση",
      backTitle: "Να έρθει πίσω η προηγούμενη έκδοση;",
      backAbout:
        "Το κείμενο που ισχύει τώρα κρατιέται ως προηγούμενη έκδοση, για να μπορείς να αλλάξεις γνώμη.",
      backYes: "Ναι, φέρε την πίσω",
      none: "Δεν έχεις γράψει περσόνα. Το harness μιλά όπως πάντα.",
      ready: "Ξεκίνα από ένα έτοιμο κείμενο",
      readyAbout:
        "Μπαίνει μόνο στο πεδίο. Άλλαξέ το όπως θέλεις: δεν αποθηκεύεται τίποτα πριν το πεις εσύ.",
    },
    tools: {
      title: "Διακομιστές εργαλείων",
      about:
        "Προγράμματα και διευθύνσεις που δίνουν στο harness περισσότερα εργαλεία. Κανένα δεν ξεκινά μόνο του: όταν το χρειαστεί μια εκτέλεση, σε ρωτά πρώτα.",
      servers: "Διακομιστές",
      name: "Όνομα",
      kind: "Είδος",
      program: "Πρόγραμμα",
      address: "Διεύθυνση",
      runs: "Τι τρέχει",
      from: "Πού είναι γραμμένος",
      own: "Στο δικό σου αρχείο, για κάθε έργο",
      projectNote:
        "Αυτός είναι γραμμένος σε αρχείο του έργου. Από εδώ φαίνεται μόνο, και δεν αλλάζει.",
      without: "Έμεινε έξω, γιατί μοιάζει με κλειδί ή κωδικό:",
      hidden: "Δεν χρησιμοποιείται: υπάρχει άλλος διακομιστής με το ίδιο όνομα.",
      replace: "Να μπει στη θέση του παλιού",
      replaceAbout:
        "Αν έχεις ήδη έναν διακομιστή με αυτό το όνομα, ο νέος μπαίνει στη θέση του μόνο με αυτόν τον διακόπτη ανοιχτό.",
      project: "Σε αρχείο αυτού του έργου",
      variables: "Μεταβλητές",
      none: "Δεν υπάρχει διακομιστής ακόμη",
      noneAbout: "Πρόσθεσε έναν πιο κάτω. Ως τότε, υπάρχουν μόνο τα εργαλεία του harness.",
      add: "Νέος διακομιστής",
      addName: "Όνομα",
      nameWrong:
        "Λατινικά γράμματα, ψηφία, - και ένα μόνο _ τη φορά, έως 32. Αρχίζει και τελειώνει με γράμμα ή ψηφίο.",
      noCommand: "Γράψε ποιο πρόγραμμα.",
      urlWrong: "Γράψε όλη τη διεύθυνση. Αρχίζει με https:// ή http://.",
      addKind: "Είδος",
      addCommand: "Πρόγραμμα",
      addArgs: "Ορίσματα, ένα σε κάθε γραμμή",
      addArgsHint: "Κάθε γραμμή δίνεται στο πρόγραμμα ακριβώς όπως είναι.",
      addUrl: "Διεύθυνση",
      addAbout:
        "Γράφεται στο δικό σου αρχείο, για κάθε έργο. Δεν ξεκινά τίποτα: μια εκτέλεση σε ρωτά πριν τον ξεκινήσει.",
      addWrite: "Πρόσθεσε τον διακομιστή",
      remove: (name: string) => `Σβήσε το ${name}`,
      removeAbout:
        "Σβήνεται από το δικό σου αρχείο, για κάθε έργο. Τα αρχεία των έργων δεν αλλάζουν.",
      removeYes: "Σβήσε τον διακομιστή",
      removed: (name: string) => `Το ${name} σβήστηκε.`,
      added: "Ο διακομιστής προστέθηκε",
      notes: "Τι δεν διαβάστηκε από τα αρχεία",
    },
  },
);
