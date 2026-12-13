# AGENTS.md

This repository is run by a software factory: AI agents write, test, review, and merge every change. Humans write GitHub issues; they don't write or review code.

## The app

A small Vite + TypeScript todo app.

- `index.html`: the page shell.
- `src/main.ts`: rendering and event handlers.
- `src/todos.ts`: pure functions over the todo list. Keep state changes here.
- `src/style.css`: styles.
- `tests/*.e2e.ts`: end-to-end tests.

## Commands

| Task              | Command                                                                   |
| ----------------- | ------------------------------------------------------------------------- |
| Dev server        | `pnpm dev` (port 5173)                                                    |
| Lint (oxlint)     | `pnpm lint`                                                               |
| Format (oxfmt)    | `pnpm fmt`, check with `pnpm fmt:check`                                   |
| Typecheck         | `pnpm typecheck`                                                          |
| All static checks | `pnpm check`                                                              |
| e2e tests         | `pnpm test:e2e`, one test with `pnpm test:e2e tests/<file>.e2e.ts:<line>` |
| e2e explore       | `pnpm test:e2e:explore --changed-since origin/main`                       |

Every change must pass `pnpm check` and `pnpm test:e2e`.

## e2e tests

End-to-end tests use e2e; read .agents/skills/e2e/SKILL.md before writing or running one.

- Agent steps run on the e2e verifier: its provider (Codex over ACP by default) and system prompt are in `factory/prompts/e2e-verifier.md`, which `e2e.config.ts` reads.
- `.e2e/cache/` is committed: an `agent.act` step a later check verified replays from it without a model call, in CI too. Commit the entries your tests record; delete an entry only for a test or goal you removed.
- The config starts the dev server itself. In the factory, Chromium runs in the same sandbox as the app and reaches it through `APP_URL`.

## Conventions

- TypeScript in strict mode, ES modules, `.ts` extensions in relative imports.
- Accessible markup first: every control has a label or an accessible name, so tests and users can find it by role.
- Keep changes small and focused on the issue.
- Proof files (screenshots, recordings) go in `evidence/`, which is not committed.

## The factory itself

`factory/` holds the harness: prompts in `factory/prompts/`, code in `factory/src/`. Change it only when an issue asks for a change to the factory.

- Each agent is an ACP agent (Claude Code, Codex, OpenCode, ...) that `harnesses` in `factory.config.ts` lists and a role picks with `harness:` in its `system.md`. It runs in a sandbox: a Docker container (`sandbox.driver: 'docker'`) or a temporary directory (`'local'`).
- Agents end each turn by calling the `submit_result` tool; the factory takes the result from that call.
- The reviewer runs the static checks and `pnpm test:e2e --no-cache`, audits the tests against each acceptance criterion, reviews the diff, then runs `pnpm test:e2e:explore --changed-since origin/<base>` (the active tool's `exploreCommand` under `testing` in `factory.config.ts`). Write tests that would fail without your change: tests that assert nothing or only the starting state block the review.
- `testing.tool` in `factory.config.ts` picks the testing stack the agents use: `e2e` (default) or `browser-agent` (Vitest `tests/**/*.test.ts`, the `browser` MCP server, `pnpm test:agent:live`); `FACTORY_TESTING` overrides it. What the prompts say about the tool lives in `factory/prompts/testing/<tool>/`.
- `limits.requiredChecks` in `factory.config.ts` lists CI check names that must appear and pass before the factory merges. The default `[]` merges once nothing is pending or failing, even with zero checks. Set it (for example `['Lint, format, typecheck', 'e2e']`) only when `FACTORY_GITHUB_TOKEN` is configured so CI runs on factory pull requests; otherwise every merge times out.
