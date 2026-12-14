# AGENTS.md

This repository is run by a software factory: AI agents write, test, review, and merge every change. Humans write GitHub issues; they don't write or review code.

## The app

A small Vite + TypeScript todo app.

- `index.html`: the page shell.
- `src/main.ts`: rendering and event handlers.
- `src/todos.ts`: pure functions over the todo list. Keep state changes here.
- `src/style.css`: styles.
- `tests/*.e2e.ts`: end-to-end tests (e2e mode).
- `tests/*.test.ts`: the same browser tests on Vitest (browser-agent mode); `tests/support/` holds their fixtures.
- `tests/factory/*.test.ts`: the factory's own tests on Vitest, without a browser or a model.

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
| Agent tests       | `pnpm test:agent`, live with `pnpm test:agent:live`                       |
| Agent explore     | `pnpm test:agent:explore --changed-since origin/main`                     |
| Factory tests     | `pnpm test:factory` (Vitest, no browser or model)                         |

Every change must pass `pnpm check`, `pnpm test:factory`, and the tests of the active testing mode.

## Testing modes

The factory tests the app in one of two modes: `testing.tool` in `factory.config.ts` (`e2e` by default), or `FACTORY_TESTING=e2e|browser-agent` for one run. Your task's prompt names the active mode's commands.

## e2e tests

End-to-end tests use e2e; read .agents/skills/e2e/SKILL.md before writing or running one.

- Agent steps run on the e2e verifier: its provider (Codex over ACP by default) and system prompt are in `factory/prompts/e2e-verifier.md`, which `e2e.config.ts` reads.
- `.e2e/cache/` is committed: an `agent.act` step a later check verified replays from it without a model call, in CI too. Commit the entries your tests record; delete an entry only for a test or goal you removed.
- The config starts the dev server itself. In the factory, Chromium runs in the same sandbox as the app and reaches it through `APP_URL`.

## browser-agent tests

Vitest tests (`tests/*.test.ts`) with Playwright and agent steps from `@sideform/browser-agent`; read .agents/skills/browser-agent/SKILL.md before writing or running one.

- Agent steps run on the model that `OPENROUTER_API_KEY` (or `BROWSER_AGENT_API_KEY`) and `BROWSER_AGENT_*` configure, with the rules of `factory/prompts/e2e-verifier.md`.
- `.browser-agent/cache/` is committed: a verified step replays from it without a model call. `.browser-agent/results/` (screenshots, explore report, app log) is not.
- Vitest starts the dev server itself; the `browser` MCP server (`pnpm exec browser-agent-mcp`) and explore need it running at `APP_URL`.
- To debug a failing test, call `browse_open_test` on the `browser` MCP server: it runs the test on the session's browser and stops on the failing screen. The `page` fixture in `tests/support/agent.ts` attaches to it with `attachToOpenTest()`; open the app with an absolute URL there, not `page.goto('/')`.

## Conventions

- TypeScript in strict mode, ES modules, `.ts` extensions in relative imports.
- Accessible markup first: every control has a label or an accessible name, so tests and users can find it by role.
- Keep changes small and focused on the issue.
- Proof files (screenshots, recordings) go in `evidence/`, which is not committed.

## The factory itself

`factory/` holds the harness: prompts in `factory/prompts/`, code in `factory/src/`. Change it only when an issue asks for a change to the factory.

- Each agent is an ACP agent (Claude Code, Codex, OpenCode, ...) that `harnesses` in `factory.config.ts` lists and a role picks with `harness:` in its `system.md`. It runs in a sandbox: a Docker container (`sandbox.driver: 'docker'`) or a temporary directory (`'local'`).
- Agents end each turn by calling the `submit_result` tool; the factory takes the result from that call.
- The reviewer runs the static checks and the active mode's live suite (`pnpm test:e2e --no-cache` or `pnpm test:agent:live`), audits the tests against each acceptance criterion, reviews the diff, then runs the mode's explore command with `--changed-since origin/<base>` (`exploreCommand` under `testing` in `factory.config.ts`). Write tests that would fail without your change: tests that assert nothing or only the starting state block the review.
- `testing.tool` in `factory.config.ts` picks the testing stack the agents use: `e2e` (default) or `browser-agent` (Vitest `tests/*.test.ts`, the `browser` MCP server, `pnpm test:agent:live`); `FACTORY_TESTING` overrides it. What the prompts say about the tool lives in `factory/prompts/testing/<tool>/`.
- `limits.requiredChecks` in `factory.config.ts` lists CI check names that must appear and pass before the factory merges. The default `[]` merges once nothing is pending or failing, even with zero checks. Set it (for example `['Lint, format, typecheck', 'e2e']`) only when `FACTORY_GITHUB_TOKEN` is configured so CI runs on factory pull requests; otherwise every merge times out.
