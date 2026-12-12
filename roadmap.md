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

## Reliability

- ✅ Checkpoints: unfinished implementer work is pushed every 5 minutes and when a run stops; the next run continues it.
- ✅ Usage limits: an agent waits for its subscription's limit to lift (up to 3 hours) and continues in the same session.
- 🟡 One sign-in shared by many sandboxes: when Codex refreshes its token in one container, the others and the host keep the old one. Copy the refreshed `~/.codex/auth.json` back to the host after each session, or use an API key in CI.
- 🟡 `watch`: priorities, retry of `blocked` issues after a usage limit, and a timeout on a stale `in-progress` label.
- 🟢 CI on factory pull requests: set `FACTORY_GITHUB_TOKEN` and `limits.requiredChecks`, so merges wait for CI.
