# Roadmap

Ways the factory could run in the future: where it runs, where agents work, which git hosts and task trackers it serves, and which agents and models do the work. Nothing here is promised; each entry says what exists today and roughly what it would take.

Status: ✅ works today · 🟢 small change (configuration or one adapter file) · 🟡 a new adapter behind an existing interface · 🔴 needs a new interface in the factory.

## How the factory is put together

Three seams decide what each entry costs:

- **Sandbox** (`factory/src/sandbox/types.ts`): where an agent works. Five operations (`exec`, `spawn`, `readFile`, `writeFile`, `kill`) and a few fields such as `id` and `home`. A new place to run agents is one driver file.
- **Agent harness** (`harnesses` in `factory.config.ts`): any agent that speaks the Agent Client Protocol (ACP) on stdio. A new agent is a config entry: command, install line, variables and files it signs in with.
- **GitHub** (`factory/src/github.ts`, about 15 calls): issues, labels, comments, pull requests, checks, and merges. Today this is the only code host and the only task tracker. Other hosts and trackers need this split into two interfaces first: a **code host** (branches, pull requests, checks, merge) and an **issue source** (read issues, comment, label, close).

## Where the factory runs

| Option                                                           | Status | Notes                                                                                                                                                             |
| ---------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub Actions, one run per labeled issue                        | ✅     | `.github/workflows/factory.yml`. Issues run in parallel.                                                                                                          |
| Your machine: `pnpm factory run <issue>` or `pnpm factory watch` | ✅     | `watch` takes the oldest labeled issue, one at a time.                                                                                                            |
| A server or VPS running `pnpm factory watch`                     | 🟢     | Ship a systemd unit or a docker-compose file. Add issue priorities, retrying `blocked` issues after a usage limit, and releasing a stale `in-progress` label.     |
| Self-hosted GitHub Actions runner                                | 🟢     | `runs-on: self-hosted` in the workflow. The Codex or Claude login stays on your machine, so no `CODEX_AUTH_JSON` secret, and it removes the shared-login problem. |
| GitLab CI, Gitea and Forgejo Actions, Bitbucket Pipelines        | 🔴     | The runner part is easy (same commands); each needs the code-host and issue-source interfaces for its own API.                                                    |
| TeamCity (JetBrains), Jenkins, Buildkite                         | 🟢     | Any CI that can run a shell step on a label or webhook can run `pnpm factory run <issue>` against GitHub today.                                                   |
| Kubernetes: a Job per issue, or a Deployment running `watch`     | 🟡     | Pairs with a Kubernetes sandbox driver below.                                                                                                                     |

## Where agents work (sandbox drivers)

| Option                               | Status | Notes                                                                                                   |
| ------------------------------------ | ------ | ------------------------------------------------------------------------------------------------------- |
| Docker, a container per agent        | ✅     | The default.                                                                                            |
| Local temporary directory            | ✅     | No isolation; for debugging.                                                                            |
| Remote Docker host (`DOCKER_HOST`)   | 🟢     | Probably works today, since the driver calls the `docker` CLI; untested.                                |
| Podman                               | 🟢     | Nearly the same CLI as Docker.                                                                          |
| Kubernetes pods                      | 🟡     | `kubectl exec` and `kubectl cp` map onto those operations. Good for many issues at once.                |
| Daytona sandboxes                    | 🟡     | Cloud sandboxes with a TypeScript SDK: create, exec, file upload and download.                          |
| E2B                                  | 🟡     | Removed from this fork as a hard dependency; could return as an optional driver.                        |
| Modal sandboxes, Fly Machines        | 🟡     | Cloud containers with exec and file APIs.                                                               |
| GitHub Codespaces, Coder, Gitpod/Ona | 🟡     | Remote dev environments: the agent works where a human can open the same workspace.                     |
| JetBrains CodeCanvas                 | 🟡     | JetBrains' remote dev environments; same idea, and a JetBrains IDE can attach to the agent's workspace. |
| Firecracker microVMs                 | 🔴     | Stronger isolation than containers; most work to run yourself.                                          |

Each cloud driver also needs the app's URL for the e2e browser (`appPort`, `APP_URL`): either Chromium runs in the same sandbox, as with Docker, or the provider exposes the port.

## Code hosts

| Option                             | Status | Notes                                                         |
| ---------------------------------- | ------ | ------------------------------------------------------------- |
| GitHub                             | ✅     |                                                               |
| GitLab (merge requests, pipelines) | 🔴     | After the code-host split.                                    |
| Gitea, Forgejo                     | 🔴     | GitHub-like API; the cheapest second host.                    |
| Bitbucket, Azure DevOps            | 🔴     |                                                               |
| Plain git, no host                 | 🔴     | Push branches and write the review to a file; a human merges. |

## Task trackers (where issues come from)

Today the factory reads GitHub issues and talks back on them. With an issue-source interface, the task could live in a tracker while the code stays on GitHub: the factory reads the task, links the pull request back, and moves the task's status.

| Option                                             | Status | Notes                                                               |
| -------------------------------------------------- | ------ | ------------------------------------------------------------------- |
| GitHub Issues                                      | ✅     | Label `factory`.                                                    |
| Linear                                             | 🔴     | Label or status as the trigger; webhooks or polling.                |
| Jira                                               | 🔴     |                                                                     |
| YouTrack (JetBrains)                               | 🔴     | REST API and workflows; a tag or state as the trigger.              |
| GitLab issues                                      | 🔴     | Comes with the GitLab code host.                                    |
| Notion databases, ClickUp, Asana, Trello, Shortcut | 🔴     | A status column as the trigger.                                     |
| Chat as intake (Slack, Telegram)                   | 🔴     | A message becomes an issue in one of the above, then runs as usual. |

## Agents (ACP harnesses)

| Option                                                        | Status | Notes                                                                                      |
| ------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------ |
| Codex (subscription or API key)                               | ✅     | Every role by default.                                                                     |
| Claude Code (subscription or API key)                         | ✅     | Configured and tested with a scripted agent; not yet run live in Docker.                   |
| OpenCode (any provider, OpenAI-compatible endpoints included) | ✅     | Configured; not yet run live.                                                              |
| Gemini CLI, Qwen Code, Goose                                  | 🟢     | One `harnesses` entry each, once their ACP mode is checked against `factory/src/agent.ts`. |
| JetBrains Junie                                               | 🟢     | If its CLI speaks ACP; to check.                                                           |

## JetBrains products, together

- **YouTrack** as the task tracker (above).
- **TeamCity** as the runner (above).
- **CodeCanvas** as the sandbox (above).
- **Junie** as an agent (above).
- **Qodana** as one more check the reviewer runs: add its command to `checks` in `factory.config.ts`.
- **JetBrains IDEs** can act as ACP clients, according to JetBrains: a developer could open an agent's sandbox, or run a factory role by hand from the IDE, with the same prompts.

## Models and the e2e verifier

- ✅ Any model a harness offers, chosen per role with `model:` and `effort:`.
- ✅ The verifier on Codex or Claude over ACP, or on Anthropic or any OpenAI-compatible URL with a key.
- 🟢 Local models (Ollama, vLLM, LM Studio) through OpenCode or the `openai-compatible` verifier.
- ✅ Another testing stack: `testing.tool: 'browser-agent'` (or `FACTORY_TESTING=browser-agent`) swaps e2e for Vitest with @sideform/browser-agent on any OpenAI-compatible model, OpenRouter by default. Another stack is one more entry under `testing.tools` and a folder of prompt fragments.

## Testing

How well the factory proves a change, measured against the usual kinds of testing. Agents write the tests here, so the question is not only "are there tests" but "would they catch a bug".

| Kind                                 | Today                                                                                                                                                                                                               | Status |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Integration and end-to-end tests     | Every acceptance criterion needs an e2e test; the gate refuses work without a changed test file and a screenshot; the reviewer reruns the whole suite with `--no-cache` and audits each test against its criterion. | ✅     |
| Snapshot and golden tests            | Screenshots and recordings are evidence for people, not assertions. The e2e cache of agent steps replays recorded verifier decisions, which is close to a golden run.                                               | 🟡     |
| Property-based testing, fuzzing      | Only `e2e explore`: the reviewer probes the changed behavior as an agent. Nothing generates inputs systematically.                                                                                                  | 🟡     |
| Model-based and differential testing | None. Contract tests do not apply while the app has no API.                                                                                                                                                         | 🔴     |
| Mutation testing                     | None automated. The reviewer judges by reading whether a test "would fail without the change".                                                                                                                      | 🔴     |

Planned, cheapest and most useful first:

1. 🟢 **Revert check, the cheapest mutation test.** Between the implementer and the reviewer, the factory puts the changed source files back to the base branch, keeps the new tests, and runs them: they must fail. A test that passes without the change goes back to the implementer. Deterministic, no model involved, and it catches the commonest flaw of agent-written tests: asserting the starting state, or nothing. It belongs in the gate (`gate()` in `factory/src/pipeline.ts`).
2. 🟢 **Property-based tests for pure logic.** State changes live in pure functions (`src/todos.ts`), which suit fast-check: for example, clearing completed todos keeps the open ones in order, a second clear changes nothing, and the remaining count is unchanged. The planner and implementer prompts ask for properties of every changed pure function. If e2e can run code-only tests, as it appears to, no new runner is needed.
3. 🟡 **Model-based UI tests.** fast-check generates random sequences of add, toggle, delete, clear, and reload; each runs in the browser and on a plain model of the list, and the two states are compared after every step. Finds the state-sync bugs a planner lists as risks.
4. 🟡 **Mutation testing on the changed lines.** Stryker, scoped to the diff, with the fast property tests killing the mutants; browser tests are too slow for every mutant. After 1 and 2.
5. 🟡 **Visual golden screenshots** of the key screens, so an accidental layout change fails a test. The cost: an agent has to update the baselines on every intended UI change.

Differential testing can wait: running the whole suite on the branch already catches regressions of old behavior.

## Reliability

- ✅ Checkpoints: unfinished implementer work is pushed every 5 minutes and when a run stops; the next run continues it.
- ✅ Usage limits: an agent waits for its subscription's limit to lift (up to 3 hours) and continues in the same session.
- 🟡 One sign-in shared by many sandboxes: when Codex refreshes its token in one container, the others and the host keep the old one. Copy the refreshed `~/.codex/auth.json` back to the host after each session, or use an API key in CI.
- 🟡 `watch`: priorities, retry of `blocked` issues after a usage limit, and a timeout on a stale `in-progress` label.
- 🟢 CI on factory pull requests. Today the factory opens and merges pull requests with the workflow's `GITHUB_TOKEN`, so CI never checks its work:
  - **What happens.** A `pull_request` run started by `GITHUB_TOKEN` waits for a person with write access to press "Approve workflows to run" ([GitHub docs](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)). Nobody presses it, the factory merges, and GitHub closes the run as a failure with no jobs and the generic text "workflow file issue". The merge push to `main` starts no run at all. Seen on PR #12 of the fork (run 49135393523, 2026-12-13).
  - **Why the factory merges anyway.** `checks()` in `factory/src/github.ts` reads check runs and commit statuses. A run that waits for approval has neither, and `limits.requiredChecks: []` merges on zero checks.
  - **Fix, preferred.** A GitHub App installed only on this repository. Its permissions: Contents, Pull requests, and Issues read and write; Checks, Commit statuses, and Metadata read. In `factory.yml`, mint a token with `actions/create-github-app-token` before `pnpm factory run` and pass it as `GITHUB_TOKEN`. App tokens trigger `pull_request` and `push` runs, last an hour, and belong to no person.
  - **Fix, quickest.** A fine-grained personal token in the `FACTORY_GITHUB_TOKEN` secret, which `factory.yml` already reads. Same permissions, this repository only. Pull requests then come from your account, and the token expires.
  - **With either fix,** set `limits.requiredChecks: ['Lint, format, typecheck', 'e2e']` (add `'Agent tests'` in browser-agent mode), so a merge waits for CI. Without a token that triggers CI, every merge then times out after `ciWaitMs` (15 minutes).
