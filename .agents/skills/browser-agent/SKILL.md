---
name: browser-agent
description: Writes, runs, and debugs the app's browser tests in browser-agent mode (Vitest + Playwright + @sideform/browser-agent agent steps), drives the app live over the `browser` MCP server, and explores a change with browser-agent-explore. Use when factory.config.ts `testing.tool` or FACTORY_TESTING is `browser-agent`.
---

# browser-agent: agent steps in Vitest tests

Tests are Vitest files `tests/*.test.ts`. Each test gets a Playwright
`page` (a fresh browser context, already open at the app) and an `agent` that
runs natural-language steps on that same page. A verified agent step is stored
in `.browser-agent/cache/` and replays with Playwright, without a model call.

## Commands

| Task | Command |
| --- | --- |
| Run the suite (replays cached steps) | `pnpm test:agent` |
| One file | `pnpm test:agent tests/<name>.test.ts` |
| One test | `pnpm test:agent tests/<name>.test.ts -t "<test name>"` |
| Live run, no cache, rewrites entries | `pnpm test:agent:live` |
| Explore the change | `pnpm test:agent:explore --changed-since origin/<base>` |

Vitest starts the dev server itself (`tests/support/app.ts`), or reuses one that
answers at `APP_URL`. The `browser` MCP server and explore do not start it: run
`pnpm dev` in the background first when nothing answers at `APP_URL`.

The model: `OPENROUTER_API_KEY` or `BROWSER_AGENT_API_KEY`, optional
`BROWSER_AGENT_MODEL`, `BROWSER_AGENT_JUDGE_MODEL`, `BROWSER_AGENT_BASE_URL`.
Without a key, a step that has to run live fails with
`AgentStepError: ... no model: set OPENROUTER_API_KEY or BROWSER_AGENT_API_KEY ...`.

The judge: a second model re-checks every pass of a live `agent.assert` and of
an explore scenario, and can turn it into a fail. On OpenRouter it is
`openai/gpt-6-luna` unless `BROWSER_AGENT_JUDGE_MODEL` names another model;
`BROWSER_AGENT_JUDGE_MODEL=off` turns it off. A pass the judge could not review
is not a pass: the assert fails with `AgentStepError: ... the judge could not
review the pass: ...`, and explore reports the scenario `inconclusive`. Rerun
it; a repeated judge error is a provider problem, not a test bug. `act` and
`extract` have no judge: check their effect with `page` or `agent.assert`.

## A complete file

```ts
import { describe } from 'vitest';
import { expect, test } from './support/agent.ts';

describe('todos', () => {
  const title = 'Write the release notes';
  const other = 'Book the venue';
  const addTodo = 'Add a todo named {title}';

  test('deletes a todo', async ({ agent, page }) => {
    const todo = page.getByRole('checkbox', { name: title, exact: true });
    await agent.act(addTodo, { params: { title: other } });
    await agent.act(addTodo, { params: { title } });
    await todo.waitFor();

    await agent.act('Delete the todo named {title}', { params: { title } });

    await expect.poll(() => todo.count()).toBe(0);
    await expect.poll(() => page.getByRole('checkbox', { name: other, exact: true }).isVisible()).toBe(true);
  });
});
```

Import `test` and `expect` from `./support/agent.ts`, `describe` from `vitest`.

## Test shape

- One `describe` per feature, one behavior per test: arrange, act, assert, with
  every check at the end. Split a test whose name joins two behaviors with "and".
- Wait for a middle state with a locator: `await locator.waitFor()`, or
  `page.getByRole('checkbox', { name, checked: true }).waitFor()`. Never assert
  mid-way, never sleep.
- In a list, add two items, act on the second one shown, and check the first
  is unchanged.
- Each test owns its state and passes alone, twice in a row.
- A test must fail without the change it proves. A test that checks only the
  starting state, or checks nothing, blocks the review.

## Agent steps or exact Playwright steps

- `agent.act(instruction, { params })`: what a user does (fill a form, click
  through a flow, edit, delete). Throws `AgentStepError` when it cannot.
- `agent.assert(claim, { params })`: a claim about the screen that a locator
  cannot state well. Throws `AgentAssertionError` when it is false.
- `agent.extract(question)`: returns an answer as text. Always live, never
  cached, fails in `replay` mode: avoid it in committed tests.
- `page` (Playwright) for exact mechanics: an empty submit, a key press,
  reload (`page.reload()`), and for exact checks. Locate by role and
  accessible name: `page.getByRole('button', { name: 'Add', exact: true })`.
- Check results with `expect.poll(() => locator.isChecked()).toBe(true)`,
  `.textContent()`, `.count()`, `.isVisible()`, `.isHidden()`. A role lookup
  skips hidden elements: add `includeHidden: true` to check that one is hidden.
- Put values in `params` and name them in the instruction with `{name}`:
  `agent.act('Add a todo named {title}', { params: { title } })`. Params are
  part of the cache key. The values of secret-named params (`password`,
  `token`, `code`) never appear in messages, and a step that held one is not cached.

## The cache

- `.browser-agent/cache/` is committed: one JSON file per test (its scope is
  `<file> > <describe> > <test>`). Commit the entries your tests record. Delete
  a file to re-record its test; delete the files of a test you removed.
- `BROWSER_AGENT_CACHE`: `auto` (default) replays and runs live on a miss or a
  failed replay; `replay` never calls a model, a miss fails with
  `no cached entry`; `off` always runs live and rewrites the entries
  (`pnpm test:agent:live`).
- Not cached, so live on every run: `extract`; an `assert` whose checks were
  not all deterministic (text, element, value, count, url) or that acted on the
  page; an `act` that touched an iframe, an upload or another tab, or held a
  secret. Prefer a Playwright check over such an `assert`.
- Renaming a test, a `describe` or a file changes its scope: its steps run live
  once and record a new file.

## The `browser` MCP server

A live headless browser on the app (`pnpm exec browser-agent-mcp`, `APP_URL`).
No model: you are the one who acts.

| Tool | Use |
| --- | --- |
| `browse_open` | `{ url? }`: no url opens `APP_URL`; `/path` resolves against it. Returns a snapshot. |
| `browse_snapshot` | Controls with an `index` and a `snapshotId`. |
| `browse_act` | `{ action, index, snapshotId, text?, key? }`, or `{ snapshotId, actions: [...] }` (up to 10). Actions: click, type, select, press, hover, scroll, upload, back, forward, reload, wait, viewport. Prefer `index` from the latest snapshot to `target` text: a visually hidden `<label>` matches text but cannot be typed into. |
| `browse_read` | Visible text, `{ selector?, maxChars? }`. |
| `browse_screenshot` | Look at the page (`annotate: true` numbers the controls). |
| `browse_assert` | `{ checks: [...] }`, 1 to 10: `text`, `element` (`selector` or `index`, `state`: visible, hidden, checked, ...), `value`, `count`, `url`, `no_console_errors`, `no_failed_requests`. Returns `{ passed, results }`. |
| `browse_tabs`, `browse_find_images` | Tabs; images on the page. |
| `save_screenshot` | `{ path: "evidence/<name>.png", fullPage? }`, relative to the repo. |
| `start_recording`, `stop_recording` | `{ path: "evidence/<name>.webm" }`, then stop to write the video. |
| `browse_open_test` | `{ file, line? \| name?, cache?, timeoutMs? }`: runs one test on this browser and stops where it failed. See "Debugging a failure". |

Use it to look at a screen before you write a step, and for evidence.

## Explore

`pnpm test:agent:explore --changed-since origin/<base>` reads the diff, plans up
to 5 scenarios for the user-visible change, runs each in its own browser with
the QA judge, and writes `.browser-agent/results/explore/report.md` (and
`report.json`, screenshots, traces). A failed scenario runs up to twice more
(`reruns`) and is triaged (`triage`, `recheck`) before it counts: one that does
not come back, or that fails only on a check its own steps make impossible, is
`inconclusive` with a reason that starts `Not reproduced:` or `Not a defect`.
`--no-confirm` turns this off. Exit codes: `0` no scenario failed and one
passed (or the change is not user-visible), `1` a scenario failed (a finding:
read the report), `2` it could not run or proved nothing (no key, no app at
`APP_URL`, git error, every scenario `inconclusive`; message on stderr).
`--context issue.md` gives it the acceptance criteria.

## Debugging a failure

Open the failing test in the `browser` MCP session, with the dev server running
at `APP_URL`:

```jsonc
// browse_open_test: any line inside the test works, a stack-trace line too
{ "file": "tests/todos.test.ts", "line": 25 }
{ "file": "tests/todos.test.ts", "name": "deletes a todo", "cache": "replay" }
```

It runs that one test on the session's browser and leaves the page where the
test stopped. The result has `status` (`passed`, `failed`, `error`),
`failure.message`, `failure.line`, `failure.step` (the agent step that failed:
kind, instruction, `source` replay or live, error), `steps`, and a snapshot.
Look with `browse_snapshot`, `browse_screenshot` and `browse_assert`, try a
fix with `browse_act`, change the code or the test, and call it again until
`status` is `passed`. `cache: "replay"` shows exactly what CI sees, without a
model call; `cache: "auto"` re-records a step after an intended UI change. The
`page` fixture (`tests/support/agent.ts`) attaches to the session with
`attachToOpenTest()`; keep it that way, and open the app with an absolute URL
(`page.reload()` or `inject('appUrl')`), not `page.goto('/')`.

- A failed test saves a screenshot in `.browser-agent/results/`; the dev
  server log is `.browser-agent/results/app.log`.
- A replay that fails in `auto` runs the step live: when the screen changed on
  purpose, the live run re-records the entry. Commit the updated file.
- Run one test with `-t` and `BROWSER_AGENT_CACHE=off` to see the step live.
