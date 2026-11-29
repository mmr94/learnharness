<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# No guessing

All design authority belongs to the human. **Never guess a design or implementation decision.** If anything is ambiguous — naming, behavior, data shapes, UX, defaults, scope boundaries, prompt wording — STOP and ask with the ask-user-question tool before proceeding. If you are "a little unsure," you are unsure: ask. A wrong guess is far more expensive than a question. Ask early, ask specific, one question per call.

Concretely: first investigate and plan rigorously (asking the user design questions along the way), get the plan approved by the user, and only then implement. Implementation should be mechanical execution of an approved plan — not interpretation.

## Personal fork: local development and maintenance

- Read `docs/LOCAL_SETUP.md` and `docs/ROADMAP_PERSONNALISATION.md` before changing this fork. The installation mission explicitly authorizes ordinary setup, verification, documentation, and minimal launch fixes; do not ask again for steps already authorized by the user. Ask before making new product decisions or starting roadmap extensions.
- Use the Node version in `.nvmrc`, `npm ci`, then `npm run plugins:setup`. Keep lockfiles reproducible and generated plugin SDKs/bundles out of Git.
- Preserve the AGPL-3.0-only license, upstream history, attribution, and existing layer/import boundaries. Prefer public plugin API v1 over core changes; use type-only SDK imports.
- Never copy authentication from Codex, Claude, another app, or a personal profile into LearnHarness. Use the app-owned ChatGPT sign-in or the unmodified official Claude CLI. Never silently choose an API-key provider or label unpriced usage as free.
- Do not commit credentials, `.env.local`, learning records, firmware tokens, or raw captures. Keep the server on localhost unless a private access gate has been deliberately configured. A host allowlist is not a login.
- Plugins have the OS user's privileges. Firmware/code execution requires explicit project scope, bounded processes/output, cancellation, and separate handling of observations versus pedagogical assessment. Never write core graph/chat files directly from a plugin.
- For runtime changes run the affected existing tests, typecheck, lint, and build as appropriate. Use synthetic fixtures/isolated profiles; report live-provider and actual-device checks separately from offline regressions.
- Fetch upstream and inspect its diff before integrating it. Never force-push shared history or overwrite user changes. See the documented merge-based maintenance workflow.
