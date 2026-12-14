# e2e-software-factory

A software factory where no human writes or reviews code: label a GitHub issue `factory`, and four agents carry it to a merged pull request that proves the change works with [e2e](https://www.npmjs.com/package/e2e) tests, screenshots, and recordings.

![The todo app showing "2 remaining" under three todos, one of them done: the remaining count the factory built and proved for issue #1](docs/screenshot.png)

## How it works

The factory changes the small Vite + TypeScript todo app in this repository (`index.html`, `src/`). The app is the example; the factory lives in `factory/`. The screenshot above is the implementer's own proof for issue #1, which added the remaining count.

```mermaid
flowchart LR
  issue[Issue labeled factory] --> planner
  planner -->|plan comment| implementer
  implementer --> checks{oxlint, oxfmt, tsc, proof}
  checks -->|fail| implementer
  checks -->|pass| pr[Pull request + evidence]
  pr --> reviewer
  reviewer -->|changes requested| implementer
  reviewer -->|approved commit| merger
  merger -->|pushed a fix| reviewer
  merger --> merged[Merged, issue closed]
```

| Agent        | Default runtime and model         | Job                                                                                                                                                                                                                                                                                    |
| ------------ | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Planner      | Codex, gpt-6.2-sol, high effort   | Reads the issue and the code, writes the plan, the acceptance criteria, and how each one will be proven. Asks the author a question when the issue can't be built as written. Read-only.                                                                                               |
| Implementer  | Codex, gpt-6.2-sol, medium effort | Writes the code and the e2e tests, runs them, and saves screenshots and recordings as proof.                                                                                                                                                                                           |
| Reviewer     | Codex, gpt-6.1-terra, high effort | A separate agent in a fresh sandbox. Re-runs every check and the whole e2e suite with `--no-cache`, audits the tests against each acceptance criterion, reviews the diff, then runs `e2e explore --changed-since origin/<base>` to probe the change, and approves or requests changes. |
| Merger       | Codex, gpt-6.2-sol, medium effort | Decides how the exact commit the reviewer approved lands: merge it, merge the base branch in (which sends the change back to review), or stop.                                                                                                                                         |
| e2e verifier | Codex over ACP, gpt-6.2-sol       | Runs every `agent.act` and `agent.assert` step in the e2e tests in a real browser.                                                                                                                                                                                                     |

Every agent signs in to Codex with one ChatGPT subscription (or `OPENAI_API_KEY`); these models are ones a ChatGPT subscription offers. Every agent can run on another runtime or model: see [Agent runtimes](#agent-runtimes).

- **Proof gate.** The factory runs `pnpm lint` (oxlint), `pnpm fmt:check` (oxfmt), and `pnpm typecheck` itself, and requires a changed test and at least one screenshot or recording before it opens a pull request. When the merger answers `merge`, the factory itself merges: it refuses any commit except the one the reviewer approved, refuses on any failed check, and waits for pending checks and for every name in `limits.requiredChecks`. A refusal goes back to the merger, up to three times.
- **Adversarial review.** After the checks, the reviewer treats tests that assert nothing, assert only the starting state, or would pass without the change as blocking. Then it runs `pnpm test:e2e:explore --changed-since origin/<base>` (the active tool's `exploreCommand` under `testing` in [`factory.config.ts`](factory.config.ts)), which drives the app through what the branch changed: edge inputs, empty states, reloads, and flows the tests missed. A confirmed defect in the changed behavior blocks the merge.
- **Review loop.** When the reviewer requests changes, the factory sends its summary, every check with its result, and every finding (severity, `path:line`, body) to the implementer's own session ([`fix-review.md`](factory/prompts/implementer/fix-review.md)), runs the checks again, and starts a new review round. Retry limits live in [`factory.config.ts`](factory.config.ts).
- **Any ACP agent, in a sandbox you run.** Each agent is a coding agent that speaks the [Agent Client Protocol](https://agentclientprotocol.com) (Claude Code, Codex, OpenCode, or any other), started inside a sandbox: a Docker container per agent by default ([`factory/src/sandbox/`](factory/src/sandbox)). The factory is the ACP client on the host: it holds the credentials, records the transcript, and answers permission requests ([`factory/src/agent.ts`](factory/src/agent.ts)). The planner and implementer share a sandbox; each review round and the merge get a fresh clone in a new one. Chromium runs inside the same sandbox as the app.
- **No GitHub token in the sandbox.** Git that talks to GitHub runs on the host, in a mirror of the repository: the sandbox receives and hands back commits as git bundles, so no hook, profile, or process in it ever runs next to the token. No harness setting can forward a GitHub or Actions token to an agent. The merger only decides; the factory pushes and merges.
- **Structured hand-offs.** Each agent ends its turn by calling a `submit_result` tool whose input schema is the stage's result ([`factory/src/schemas.ts`](factory/src/schemas.ts)). The factory takes the result from the tool call it sees in the ACP stream and checks it against the schema, so the pipeline never parses prose and no file in the repository can stand in for a result. The agent and the code it runs share one user in the sandbox, so this is not a wall against a pull request built to attack the factory: like prompt injection through the issue, that stays the factory's known limit.

### Agent runtimes

Runtimes are listed under `harnesses` in [`factory.config.ts`](factory.config.ts): the ACP command, how the Docker image installs it, and which host variables and files it may receive. Three come configured:

| Harness    | ACP command        | Signs in with                                                                                                 |
| ---------- | ------------------ | ------------------------------------------------------------------------------------------------------------- |
| `claude`   | `claude-agent-acp` | `ANTHROPIC_API_KEY`, or a Claude Pro or Max subscription: `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token` |
| `codex`    | `codex-acp`        | `OPENAI_API_KEY`, or a ChatGPT subscription: the `~/.codex/auth.json` that `codex login` saves                |
| `opencode` | `opencode acp`     | Any provider OpenCode supports, OpenAI-compatible endpoints included, with keys or `opencode auth login`      |

A role picks its runtime in the frontmatter of its `system.md`:

```yaml
harness: codex
model: gpt-6.2-astra # a model value the runtime offers; omit for its default
effort: high
```

To reach an OpenAI-compatible endpoint (vLLM, LiteLLM, OpenRouter, a local server), give the role `harness: opencode` and describe the provider in `factory/harness/opencode.json` (start from [`opencode.example.json`](factory/harness/opencode.example.json)), which the factory copies into the sandbox as OpenCode's config; the role's `model` is then `my-endpoint/my-model`. Any other ACP agent works the same way: add it to `harnesses` with its command, install line, and the variables it signs in with, then run `pnpm factory template`. Each runtime reports cost its own way, so the cost shown for a stage may be missing.

### Prompts and settings

Every prompt is Markdown under [`factory/prompts/`](factory/prompts):

```
factory/prompts/
  planner/      system.md  task.md
  implementer/  system.md  task.md  fix-checks.md  fix-review.md
  reviewer/     system.md  task.md
  merger/       system.md  task.md  retry.md
  testing/      e2e/  browser-agent/
  e2e-verifier.md
```

- `system.md` is the agent's system prompt, appended to its runtime's own. Its frontmatter sets `harness`, `model`, `effort`, `timeoutMs`, and `readOnly` (edit permissions are refused, and anything left in the working tree is discarded).
- The other files are the task the agent receives. `{{issue.title}}`-style placeholders are filled in at run time; an unknown placeholder fails the run instead of sending an empty string.
- `testing/<tool>/` holds what the prompts say about the testing tool: which MCP server, skill, and commands to use. `{{testing.<file>}}` in a prompt inserts a file from the active tool's folder, and `{{testing.liveCommand}}`-style values come from `testing` in `factory.config.ts`.
- [`e2e-verifier.md`](factory/prompts/e2e-verifier.md) is the system prompt of the agent inside e2e tests, and its frontmatter picks the provider: `acp-codex` (default, with `gpt-6.2-sol`), `acp-claude`, `anthropic`, or `openai-compatible` with `baseUrl`, `model`, and `apiKeyEnv`. `E2E_VERIFIER_PROVIDER` (and `E2E_VERIFIER_MODEL`) override the provider for one machine or job. [`e2e.config.ts`](e2e.config.ts) reads it.

Pipeline settings (labels, sandbox driver and image, harnesses, checks, testing tool, retry limits) live in [`factory.config.ts`](factory.config.ts).

### Testing tool

`testing.tool` in `factory.config.ts` picks how agents test the app, and `FACTORY_TESTING` overrides it for one run (a repository variable in GitHub Actions):

- `e2e` (default): e2e.dev tests in `tests/*.e2e.ts`, the `e2e` MCP server, and the e2e verifier.
- `browser-agent`: Vitest tests in `tests/*.test.ts` with @sideform/browser-agent, the `browser` MCP server, `pnpm test:agent:live` and `pnpm test:agent:explore`. Its model signs in with `OPENROUTER_API_KEY` (or `BROWSER_AGENT_API_KEY` and `BROWSER_AGENT_BASE_URL`); `BROWSER_AGENT_MODEL` picks the model (default `deepseek/deepseek-v4.1-flash`). A judge from another model family re-checks every pass of an `agent.assert` and of an explore scenario: `openai/gpt-6-luna` on OpenRouter, another with `BROWSER_AGENT_JUDGE_MODEL`, none with `BROWSER_AGENT_JUDGE_MODEL=off`. The MCP tool `browse_open_test` runs one failing test on the session's browser and stops on the failing screen; explore re-runs and triages a failed scenario before it reports a finding.

Each tool lists its commands, MCP server, skill, cache, artifacts, the variables the implementer and reviewer get, and its prompt fragments.

### Issue labels

| Label                 | Meaning                                                                                       |
| --------------------- | --------------------------------------------------------------------------------------------- |
| `factory`             | You: build this.                                                                              |
| `factory:in-progress` | A run is working on it.                                                                       |
| `factory:needs-info`  | The planner asked a question in a comment. Answer it, remove the label, and re-add `factory`. |
| `factory:blocked`     | The run stopped. The status comment and the trace say why.                                    |
| `factory:done`        | Merged and closed.                                                                            |

### Evidence and traces

Each pull request carries the implementer's screenshots and recordings, and the issue gets a status comment that the factory edits as it goes, with each stage's model, time, cost, and result. Every run is also traced:

1. **Live in the terminal**: one line per message and tool call, color-coded by agent.
2. **Trace viewer**: `pnpm factory traces` serves http://localhost:4400 with every run: a timeline of stages, each agent's full transcript, cost and tokens per stage, the e2e reports and verifier traces, and the screenshots and videos. Each run is also a self-contained `.factory/runs/<run>/index.html`. In GitHub Actions, the folder is uploaded as the `factory-trace-*` artifact.
3. **OpenTelemetry** (optional): set `OTEL_EXPORTER_OTLP_ENDPOINT` (and `OTEL_EXPORTER_OTLP_HEADERS`) to send each run to any OTLP backend as one trace, with a span per stage and, for the `claude` harness, Claude Code's own spans nested under each agent. Set `FACTORY_OTEL_REDACT=1` to leave prompts and tool content out. For Langfuse, for example:

   ```bash
   OTEL_EXPORTER_OTLP_ENDPOINT=https://cloud.langfuse.com/api/public/otel
   OTEL_EXPORTER_OTLP_HEADERS="Authorization=Basic $(printf '%s' "$LANGFUSE_PUBLIC_KEY:$LANGFUSE_SECRET_KEY" | base64)"
   ```

Where the factory could run next, and the git hosts, task trackers, sandboxes, and agents it could serve: [roadmap.md](roadmap.md).

## Getting started

Requires Node.js 24.8+ and pnpm. The factory also needs Docker.

### Run the todo app

```bash
pnpm install
pnpm dev
```

Open [http://localhost:5173](http://localhost:5173). The app needs no keys.

### Set up the factory

```bash
codex login                 # or put OPENAI_API_KEY in .env
cp .env.example .env        # then fill in what your runtimes sign in with
pnpm factory template       # build the Docker sandbox image with every harness
pnpm factory doctor         # check Docker, each agent's runtime and sign-in, the verifier, and the repository
```

| Variable                  | Used for                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `CLAUDE_CODE_OAUTH_TOKEN` | Optional. The `claude` harness or `acp-claude` verifier on a Claude subscription, from `claude setup-token`. |
| `ANTHROPIC_API_KEY`       | The same, on an API key instead.                                                                             |
| `OPENAI_API_KEY`          | Optional. Codex (every agent and the verifier) on an API key; `codex login` covers a ChatGPT subscription.   |
| `GITHUB_TOKEN`            | Optional locally (falls back to `gh auth token`). Needs contents, issues, and pull requests write access.    |

#### Sandboxes

`sandbox.driver` in [`factory.config.ts`](factory.config.ts) picks where agents run. `docker` (the default) starts one container per agent from the image `pnpm factory template` builds, with its CPU and memory limits; Ctrl-C removes a run's containers, and `pnpm factory cleanup` removes those of runs that ended without doing so, leaving runs still going alone (`--all` removes every one). `local` runs each agent in a temporary directory on your machine, with your user's rights and the runtimes installed on your machine: no isolation, for debugging the factory or where Docker is not available. Each local sandbox serves the app on a free port of its own, removing it stops every process it started, and it never overwrites a file of yours outside its directory.

### Run it from GitHub (recommended)

1. Add your ChatGPT subscription login as the repository secret `CODEX_AUTH_JSON`: `gh secret set CODEX_AUTH_JSON < ~/.codex/auth.json` after `codex login` (or add `OPENAI_API_KEY`), plus the keys of any other runtime you configured. The workflows write it to `~/.codex/auth.json` on the runner, the factory copies it into each agent's sandbox, and the runner deletes it when the job ends. The runner and your machine then share one login: if either one refreshes it and the other stops signing in, run `codex login` and set the secret again. The workflow builds the sandbox image on the runner.
2. Optional: add `FACTORY_GITHUB_TOKEN`, a fine-grained token or GitHub App token. Pull requests opened with the default `GITHUB_TOKEN` don't trigger other workflows, so without it CI doesn't run on factory pull requests and the merger relies on the reviewer's own verification. With the token set, also list the CI job names in `limits.requiredChecks` in [`factory.config.ts`](factory.config.ts), such as `['Lint, format, typecheck', 'e2e']`: the merger then waits until every listed check has appeared and passed, instead of merging while no check has reported yet. The default `[]` merges once nothing is pending or failing, even when no check ran; a listed name that never reports (no CI-triggering token, or a workflow name instead of the job name) makes the merge time out after `ciWaitMs`.
3. Write an issue and add the `factory` label. [`.github/workflows/factory.yml`](.github/workflows/factory.yml) does the rest and uploads the trace as an artifact.

#### When GitHub refuses a workflow change

GitHub rejects a push that creates or updates a file under `.github/workflows/` unless the token may write workflows. The factory then stops before opening a pull request, labels the issue `factory:blocked`, and its status comment names the refused file. `contents: write` or `actions: write` on the built-in `GITHUB_TOKEN` is no substitute. To recover:

1. A repository administrator sets or replaces the `FACTORY_GITHUB_TOKEN` repository secret with a repository-scoped fine-grained personal access token or GitHub App installation token that has Workflows write permission in addition to contents, issues, and pull requests write.
2. Start a fresh run: dispatch the Factory workflow on `main` with the issue number (for example `9`), or run `pnpm factory run 9` locally with that token as `FACTORY_GITHUB_TOKEN`. The new run plans and implements the issue again; re-running the old workflow run may use an older revision and does not resume the rejected push.

### Run it locally

```bash
pnpm factory run 12     # one issue
pnpm factory watch      # pick up labeled issues as they come
pnpm factory traces     # browse the traces
```

## End-to-end tests

The todo app's tests are [`tests/todos.e2e.ts`](tests/todos.e2e.ts) (adding, completing, and deleting todos) and [`tests/remaining.e2e.ts`](tests/remaining.e2e.ts) (the remaining count). They drive the page with `agent.act` steps that the e2e verifier runs, and check the result with exact locators. The factory's own tests are in [`tests/factory/`](tests/factory) and run on Vitest with `pnpm test:factory`, without a browser or a model: [`agents.test.ts`](tests/factory/agents.test.ts), [`harness.test.ts`](tests/factory/harness.test.ts), [`acp.test.ts`](tests/factory/acp.test.ts), [`merge.test.ts`](tests/factory/merge.test.ts), [`sandbox.test.ts`](tests/factory/sandbox.test.ts), and [`testing.test.ts`](tests/factory/testing.test.ts) check agent settings and sign-in, the ACP runner against a scripted fake agent, the reviewer task, the merger, the merge gate, the sandboxes, and the testing tool switch. [`readme.test.ts`](tests/factory/readme.test.ts) checks this README's outline, links, and images.

Locally, Chromium runs on your machine. Install it once (add `--with-deps` on a bare Linux machine), then run the suite:

```bash
pnpm exec e2e-web install chromium
pnpm test:e2e
```

[`e2e.config.ts`](e2e.config.ts) starts the Vite dev server itself, so there's nothing else to start. Agent steps run on the verifier from [`e2e-verifier.md`](factory/prompts/e2e-verifier.md): by default Codex with `gpt-6.2-sol`, signed in by `codex login` or with `OPENAI_API_KEY` in `.env`. Run one test with `pnpm test:e2e tests/<file>.e2e.ts:<line>`, and add `--no-cache` to make the verifier run every agent step live instead of replaying the cache.

To explore what your branch changed instead of running a test file, run `pnpm test:e2e:explore --changed-since origin/main`: the verifier plans and drives flows through the change and reports each defect with a screenshot. The reviewer runs the same command against the pull request's base branch.

To run the suite the way the agents do, with the app and Chromium in a sandbox, run `pnpm factory smoke`. With the `docker` driver it needs the image from `pnpm factory template`.

## Scripts

| Command                    | Description                                                                               |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| `pnpm dev`                 | Start the todo app's dev server on port 5173                                              |
| `pnpm build`               | Build the todo app for production                                                         |
| `pnpm lint`                | Lint with oxlint                                                                          |
| `pnpm fmt`                 | Format with oxfmt (`pnpm fmt:check` to check only)                                        |
| `pnpm typecheck`           | Type-check with tsc                                                                       |
| `pnpm check`               | Run lint, format check, and typecheck                                                     |
| `pnpm test:e2e`            | Run the e2e tests                                                                         |
| `pnpm test:e2e:explore`    | Explore the app for bugs; add `--changed-since origin/main` to focus on a branch's change |
| `pnpm factory run <issue>` | Plan, implement, review, and merge one issue                                              |
| `pnpm factory watch`       | Pick up open issues labeled `factory`, one at a time                                      |
| `pnpm factory traces`      | Browse the traces of every run on port 4400                                               |
| `pnpm factory template`    | Build the Docker sandbox image with every harness installed                               |
| `pnpm factory doctor`      | Check the sandbox, each agent's runtime and sign-in, the testing tool, and the repository |
| `pnpm factory smoke`       | Run this checkout's test suite live in a sandbox, as the agents do                        |
| `pnpm factory cleanup`     | Remove sandbox containers a stopped run left behind                                       |

<a href="https://e2e.com">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/e2e-logo-white.png">
    <img src="docs/e2e-logo-black.png" alt="e2e" width="160">
  </picture>
</a>
