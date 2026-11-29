<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/lh_banner_dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/lh_banner_light.png">
    <img src="docs/assets/lh_banner_light.png" alt="LearnHarness" width="640">
  </picture>
</p>

<p align="center"><strong>An agent harness for learning.</strong></p>

<p align="center">
  <a href="https://learnharness.ai">Download</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="https://github.com/amosblomqvist/learnharness/issues">Issues</a> ·
  <a href="https://discord.gg/5tCHHQEB2e">Discord</a>
</p>

LearnHarness uses AI agents to plan and teach lessons from your current understanding to your goal. It builds a detailed picture of what you understand and how you reason. That picture is updated as you learn.

This personal fork adds French/English UI, responsive mobile navigation, installable web metadata, and an isolated multiuser deployment for Mimtech. **Open mobile issue:** the user reports insufficient responsiveness and usability in the iPhone home-screen PWA. Safari-tab and Android behavior have not been tested by the user; cause and scope remain undetermined. The 390/768/1280 px checks below cover specific scenarios, not complete mobile usability. QA tooling is being investigated; no UI fix or new test suite has been made for this report. See [mobile validation](docs/MOBILE_VALIDATION.md). Its phase 2 branch also implements evidence-backed, versioned practical sheets, idempotent Flashcards imports, 3/5/10-minute active reviews, and opt-in Web Push reminders. Phase 2 is delivered, its deployment transaction is committed, and its independent deployment checks pass. The last full phase 2 Node suite, after the no-plan initial-chat fix and before the Chrome fix, reports 5,956 tests (5,954 passed, two skipped, no failures or cancellations). Global typecheck and targeted lint pass. The deployed source includes that fix; the previously checked Next build and standalone package pass, 63 production traces contain no private or external path, and the compiled integration smoke passes twice without external network attempts. Browser CRUD/review checks pass on the compiled fixture, including version history, archive/restore, a three-minute review with pause/resume and grading, search, settings, and FR/EN switching without changing data; no JavaScript errors or horizontal overflow were observed at 390/768/1280 px, with checked targets at least 44 px. The 133 operations tests also pass, including exact-SHA export and transactional rollback tools. Independent production checks pass for four Study APIs, an actual empty lesson, a targeted owner/gateway restart with persisted data, invalid and cross-origin mutation rejection, and six unchanged files from other profiles. The release transaction is committed, and automatic generation is enabled and read back for `owner` without changing providers, consent, reminders, or the six checked files from other profiles; a full host reboot has not been tested. Chrome production HTTPS checks now pass for central login and handoff to the personal origin. A separate authenticated Chrome fixture confirms that cache-only purge preserves its worker at direct login, while logout clears cache/storage, removes the worker, and returns API 401; notification permission remains at default, without a subscription. Hotfix `4edda33e` uses HTML Referrer-Policy `strict-origin` to avoid Chrome Origin:null; both Nginx configurations and gateway image `17a050580426` are active. Personal ChatGPT sign-in is now confirmed as available, connected and plan-enabled, without connection or catalog errors; its temporary relay is closed. No AI call was made by the maintainer, so the selected model and the quality of an actual response remain unverified, as does physical-device push delivery.

Start with [local setup](docs/LOCAL_SETUP.md), [deployment](docs/DEPLOYMENT.md), [account isolation](docs/MULTIUSER_DESIGN.md), [study contracts](docs/STUDY_CONTRACT.md), [mobile and push behavior](docs/PWA.md), and the [personal roadmap](docs/ROADMAP_PERSONNALISATION.md). The accepted policy is for AI to propose step completion, a human to confirm, and then a practical sheet to be generated automatically. That option is enabled and read back for `owner` after deployment; other accounts default to off, and provider sign-in/background consent remains separate. Generated material and recall ratings do not establish mastery. Existing FSRS history is preserved. The existing global server backup mechanism has been selected without additional encryption; a LearnHarness archive has now been created and restored successfully, and is present remotely. Independent full-stream remote verification of all 9,668,362,331 bytes passes with a matching SHA; the global backup hook is now installed (exit 0), and its production dry-run passes without stopping services or creating data. Its first overnight run still needs verification. No new full backup has run since installation or ChatGPT sign-in; the restored and remotely verified archive predates that sign-in. The extra GPG/Mac tools remain inactive alternatives, with no new key, dedicated timer, or Mac copy to enable. The upstream introduction and AGPL license remain below.

Instead of just giving you an explanation, it uses your answers and thinking to decide what you need next. Teaching builds understanding one reasoning step at a time. Practice makes it usable. A persistent knowledge graph carries it across sessions.

![LearnHarness teaching session](docs/assets/teaching-session.png)

## How it works

1. **Measure.** Before teaching, the agent finds where your understanding ends on each part the lesson depends on. Your answers, confidence, and thinking show it where to start.
2. **Plan.** It works out a dependency map from that starting point to your goal. You can see the plan, and the lesson adapts when your understanding turns out different.
3. **Teach.** Each step builds on something you already understand. You predict, get an explanation, and check your understanding. Confusions are repaired before anything is built on them. The aim is for the goal to feel obviously true, not merely familiar.
4. **Practice.** Separate sessions pose varied problems that require the right knowledge to come to mind without being named first. Problems and hints adapt to your reasoning.

**Think out loud.** The thinking fields let you explain your reasoning, uncertainties, and reactions in your own words. This is how the agent gets a detailed picture rather than just a record of right and wrong answers. You can type or use dictation.

**Bring your files.** In the desktop app, attach PDFs, photos, or any other file with the paperclip, or drag them in. The file stays where it is: the message carries its path, and the agent reads it from there.

The agent can also research questions in the background, create visual explanations, show your own images in the lesson and mark them up with arrows and labels (including figures it crops straight out of your PDFs, such as lecture slides), and build interactive demonstrations.

## Knowledge that carries forward

What you are taught accumulates as propositions and reasoning chains: individual claims and the premises that lead to them. The graph shows this structure, with links back to the source sessions. You can also import notes.

Future teaching sessions can read the graph instead of starting from scratch. Practice sessions can draw their material from it. It stores the ideas and their connections, not ratings of your ability.

![LearnHarness knowledge graph](docs/assets/knowledge-graph.png)

## Download and get started

**[Download from learnharness.ai](https://learnharness.ai)** · [GitHub Releases](https://github.com/amosblomqvist/learnharness/releases)

- **macOS (Apple Silicon):** signed and notarized DMG. Drag the app to Applications.
- **Windows (x64):** run the installer. It is currently unsigned; Windows may show an “unknown publisher” or SmartScreen warning.
- **Linux (x64):** make the AppImage executable and open it, or install the Debian/Ubuntu `.deb`.

Choose your models, then start a session with what you want to understand. You can use provider API keys, supported subscription connections in the desktop app, an installed [Claude Code CLI](docs/claude-code.md), or a [custom OpenAI-compatible endpoint](docs/custom-providers.md), including a local model server. Optional dictation and web search use separate service keys. Web research can use a Tavily, Brave, Exa, Firecrawl, or Ollama key in Settings → Providers → Search. Ollama search uses its hosted service, not a local model server.

See [Getting started](docs/getting-started.md) for model setup, dictation, files, and notes imports, and [context, caching, and costs](docs/compaction-accounting.md) for advanced cache preferences.

All three platforms support in-app updates.

## Your keys, your data

- **Your keys and models.** No LearnHarness subscription or markup. Billing depends on your provider, CLI configuration, subscription, or local setup. The live cost meter estimates known API costs, not subscription, CLI, or custom-endpoint charges.
- **Local storage.** Your chats, graph, settings, and API keys live on your machine. Learning records are plain files you can inspect.
- **External services.** Models run through your configured providers. Model requests send the context needed for the task; web research and dictation also contact external services. Local storage does not mean offline processing.
- **Inspectable behavior.** System prompts are visible and editable. The app is open source under the AGPL-3.0 license.

## Development and support

```bash
npm ci
npm run plugins:setup
npm run dev        # http://localhost:3000
npm test           # fixtures and fake providers
```

See the [documentation index](docs/README.md) for all guides, [development](docs/development.md) for setup and checks, [architecture](docs/architecture.md) for the runtime, [keyboard shortcuts](docs/keyboard.md), [themes](docs/themes.md) for the theme file format, and [desktop builds and releases](docs/desktop-release.md).

For trusted local plugins, start with the [authoring guide and capability map](docs/plugin-authoring.md). It links the question, practice-problem, submission, view-context and UI contracts. Use [`examples/plugins/`](examples/plugins/) for small runnable templates, [`plugins/`](plugins/) for feature source projects, and the [host architecture](docs/plugin-architecture.md) for internals.

Questions, bug reports, and feature requests: [GitHub Issues](https://github.com/amosblomqvist/learnharness/issues).

Security vulnerabilities: report privately as described in [SECURITY.md](SECURITY.md), not in public issues.

## License

[AGPL-3.0](LICENSE)

The app is free and open forever. If we ever charge for anything, it will be for convenience — managed keys, hosting — never for features you can run locally.
