# Vendor-neutral factory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace E2B and the Vercel AI Gateway with a Docker/local sandbox and ACP-driven agent runtimes (Claude Code, Codex, OpenCode, any ACP agent), with API-key or subscription auth.

**Architecture:** `Sandbox` interface (docker, local) under `Workspace`. One ACP client (`factory/src/acp/`) runs every role; structured output comes from the `submit_result` tool call seen in the ACP stream. GitHub actions of the merger move into the pipeline.

**Tech Stack:** Node 24 TS (strip-types), `@agentclientprotocol/sdk` 2.15 (`/unstable` entry, `client()` API as used by `@e2e-dev/acp`), `@agentclientprotocol/claude-agent-acp`, `@agentclientprotocol/codex-acp`, `opencode-ai` (`opencode acp`), `@e2e-dev/acp`, `@ai-sdk/anthropic`, `@ai-sdk/openai-compatible`, Docker.

**Spec:** `docs/superpowers/specs/2026-12-12-vendor-neutral-factory-design.md`

## Global Constraints

- No `e2b`, `@e2e-dev/e2b`, `ai-gateway.vercel.sh`, `AI_GATEWAY_API_KEY`, `E2B_API_KEY` in code, configs, CI, README, AGENTS.md, prompts (`.agents/skills/e2e/` excluded).
- `GITHUB_TOKEN`, `FACTORY_GITHUB_TOKEN`, `GH_TOKEN` never reach an agent's env, whatever `harnesses.*.env` says.
- Agent result is taken from the ACP stream on the host, never from a file in the sandbox.
- Default: all roles `harness: claude`, model `claude-opus-5-5`; verifier `provider: acp-claude`.
- Every task ends with `pnpm check` green; `pnpm test:e2e tests/factory-agents.e2e.ts` green from Task 3 on.

## Review Focus

- A harness env list containing `GITHUB_TOKEN` or a `*_*` wildcard matching it → still stripped (test in Task 2).
- Codex adapter wraps MCP tool input as `{server, tool, arguments}` → result unwrapped (test in Task 3).
- Agent finishes without calling `submit_result` → one re-prompt, then `AgentError` (test in Task 3).
- Agent edits files as read-only planner → permission rejected and tree reset (test in Task 3 for rejection; Task 5 for reset).
- `mergeWhenReady` refuses → refusal goes back to merger, max 3 times, then blocked (test in Task 5).

---

### Task 1: Sandbox interface, docker and local drivers

**Files:** Create `factory/src/sandbox/types.ts`, `factory/src/sandbox/docker.ts`, `factory/src/sandbox/local.ts`, `factory/src/sandbox/index.ts`, `factory/src/workspace.ts`; delete `factory/src/sandbox.ts`; modify `factory/src/config.ts`.

**Interfaces — Produces:**

- `interface Sandbox { id; home: string; exec(cmd, {cwd?, env?, timeoutMs?}): Promise<ExecResult>; spawn(argv: string[], {cwd, env}): ChildLike; readFile(path): Promise<Uint8Array>; writeFile(path, bytes): Promise<void>; kill(): Promise<void> }` where `ChildLike = { stdin: Writable; stdout: Readable; stderr: Readable; kill(): void; exited: Promise<number> }`.
- `createSandbox(config: FactoryConfig, labels: Record<string,string>): Promise<Sandbox>`.
- `class Workspace` (same public API as today minus `sandbox`/`trafficToken`/`refreshTimeout`): `static create({config, repo, githubToken, metadata})`, `static fromSandbox(sandbox, config, repo, githubToken)`, `id`, `repoDir`, `appUrl` (`http://localhost:${appPort}`), `exec`, `execOrThrow`, `gitRemote`, `clone`, `download`, `readFile`, `writeFile`, `spawn`, `kill`; `shellQuote`, `tail` exported.
- `FactoryConfig.sandbox = { driver: 'docker' | 'local'; image: string; cpus?: number; memory?: string; repoDir: string; setup: string[] }`; `FactoryConfig.e2e = { command; exploreCommand; appPort }`; `FactoryConfig.harnesses` (Task 2).
- docker: `docker run -d --rm --label factory=1 --label factory.<k>=<v> --cpus --memory <image> sleep infinity`; exec via `docker exec -i -w <cwd> -e K=V... <id> bash -lc <cmd>`; files via `docker exec -i <id> sh -c 'cat > p'` / `cat p`. repoDir `/home/pwuser/repo` (Playwright image user `pwuser`).
- local: `mkdtemp(os.tmpdir()/factory-)`, `repoDir = <tmp>/repo`, commands via `bash -lc` with `HOME` kept.

- [ ] Implement; `pnpm typecheck`.
- [ ] Smoke manually: `node -e` script creating a docker sandbox, `exec('echo hi')`, `writeFile`/`readFile` round-trip, `kill()`.
- [ ] Commit.

### Task 2: Harness registry and agent env

**Files:** Create `factory/src/harness.ts`; modify `factory/src/prompts.ts`, `factory.config.ts`, `factory/prompts/*/system.md` frontmatter.

**Interfaces — Produces:**

- `type Harness = { command: string[]; install?: string; env?: string[]; files?: { from: string; to: string; optional?: boolean }[] }`.
- `AgentSettings = { harness: string; model?: string; effort?: string; timeoutMs?: number; readOnly?: boolean }`.
- `harnessEnv(harness: Harness, source = process.env): Record<string,string>` — names and `PREFIX_*` patterns, minus `NEVER_FORWARD = ['GITHUB_TOKEN','FACTORY_GITHUB_TOKEN','GH_TOKEN']`.
- `harnessFiles(harness): { to: string; content: Uint8Array }[]` — expands `~`, skips missing optional, throws on missing required.
- Defaults in `factory.config.ts`: `claude` → `['claude-agent-acp']`, env `ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN, ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN`; `codex` → `['codex-acp']`, env `OPENAI_API_KEY, OPENAI_BASE_URL`, files `~/.codex/auth.json` optional; `opencode` → `['opencode','acp']`, env `OPENCODE_*, OPENAI_API_KEY, OPENROUTER_API_KEY, ANTHROPIC_API_KEY`, files `~/.local/share/opencode/auth.json` optional and `factory/harness/opencode.json → ~/.config/opencode/opencode.json` optional.

- [ ] Tests in `tests/factory-agents.e2e.ts`: `harnessEnv` forwards only listed/prefixed names; strips `GITHUB_TOKEN` even when listed and when matched by `G*`; `loadAgentPrompt` defaults for all four roles (`harness: 'claude'`, `claude-opus-5-5`, planner `readOnly: true`).
- [ ] Implement, run tests, commit.

### Task 3: ACP runner with structured output

**Files:** Create `factory/src/acp/client.ts`, `factory/src/acp/result.ts`, `factory/src/result-mcp.ts`, `tests/fixtures/fake-acp-agent.ts`; rewrite `factory/src/agent.ts`; modify `factory/src/trace/recorder.ts`, `factory/src/trace/console.ts`, `factory/src/trace/viewer.ts` (transcript entries become `{ at, update }` ACP updates).

**Interfaces — Produces:**

- `runAgent<T>({ agent: AgentPrompt; task; workspace; config; stage; schema; session?: AgentSession; extraEnv?: Record<string,string> }): Promise<AgentRun<T>>`, `AgentRun<T> = { sessionId; output: T; session: AgentSession }`; `AgentSession.close()`.
- `extractResult(update): unknown | undefined` in `acp/result.ts` — accepts `rawInput` that is the arguments object, or `{server|serverName, tool|toolName, arguments|args|input}` with tool `submit_result`, or Claude `_meta.claudeCode.toolName === 'mcp__factory-result__submit_result'`; `parseJsonBlock(text)` fallback for last ```json block.
- `validate(schema, value): string[]` — minimal JSON-schema check (type/required/properties/enum/items/additionalProperties) shared by host and `result-mcp.ts`.
- `result-mcp.ts`: stdio MCP (`@modelcontextprotocol/sdk` or hand-rolled JSON-RPC lines), arg `--schema <base64 json>`, one tool `submit_result` with that schema as `inputSchema`, replies "accepted" or the validation errors. Docker image copies it to `/opt/factory/result-mcp.ts`; local driver runs it from the factory checkout.
- Permission policy: allow; when `readOnly`, reject tool calls of kind `edit|delete|move`.
- Timeout: `agent.timeoutMs ?? 3_600_000` → `session/cancel`, kill, `AgentError`.

- [ ] Fake agent (`tests/fixtures/fake-acp-agent.ts`) driven by env `FAKE_ACP_SCRIPT` (JSON list of actions: `submit`, `submit_codex_shape`, `text`, `edit_request`, `sleep`, `nothing`).
- [ ] Tests with `Workspace.fromSandbox(localSandbox)` and a harness `['node', 'tests/fixtures/fake-acp-agent.ts']`: returns the submitted object; unwraps Codex shape; falls back to json block; re-prompts once then throws when nothing submitted; rejects edit permission when readOnly and allows otherwise; second call on the same `session` continues the same ACP session id; timeout throws.
- [ ] Implement, run tests, commit.

### Task 4: Docker image and `pnpm factory template`

**Files:** Create `factory/template/Dockerfile`; delete `factory/template/build.ts`; modify `factory/src/cli.ts` (`template` command).

- [ ] Dockerfile: `FROM mcr.microsoft.com/playwright:v1.65.1-noble`; apt git ripgrep ffmpeg jq curl unzip xz-utils; Node 24 via `n`; pnpm 12; `ARG HARNESS_INSTALL` run as root; `COPY factory/src/result-mcp.ts factory/src/acp/schema-check.ts /opt/factory/`; git identity for `pwuser`; `USER pwuser`; `WORKDIR /home/pwuser`.
- [ ] `template` builds `docker build -t <config.sandbox.image> --build-arg HARNESS_INSTALL="<joined installs>" -f factory/template/Dockerfile .`.
- [ ] Build it; verify `docker run --rm <image> sh -c 'claude-agent-acp --help >/dev/null 2>&1; which claude-agent-acp codex-acp opencode node pnpm'`.
- [ ] Commit.

### Task 5: Pipeline and merger on the new runtime

**Files:** Modify `factory/src/pipeline.ts`, `factory/src/tools.ts` (keep only `mergeWhenReady`, `MergeState`), `factory/src/schemas.ts` (`mergeSchema` → `{action: 'merge'|'pushed'|'blocked', reason}`), `factory/prompts/merger/{system,task}.md`, add `factory/prompts/merger/retry.md`.

- [ ] Implementer session kept on the Factory (`implementerSession: AgentSession`), closed in `cleanup()`.
- [ ] Planner stage: after run, `git status --porcelain`; if dirty, log event and `git checkout -- . && git clean -fd`.
- [ ] Merger: host renders status (`pull_request_status` payload) into the task; on `merge` call `mergeWhenReady`; on refusal send `retry` prompt in the same session (max 3) ; on `pushed` host runs `git push origin HEAD:refs/heads/<branch>` and returns false; `blocked` → StopRun.
- [ ] Verifier env (Task 6 `verifierEnv()`) passed as `extraEnv` to implementer and reviewer only.
- [ ] Tests: publish tests run against a fake `Sandbox` (rewrite `publish()` helper); merger tests with a stub `runAgent` injected via `FactoryState.runAgent`: merge path calls `mergePullRequest` once; refusal → retry prompt, 3 refusals → blocked; `pushed` → push command logged and review again; planner dirty tree reset.
- [ ] Run tests, commit.

### Task 6: e2e verifier and e2e config

**Files:** Modify `e2e.config.ts`, `factory/prompts/e2e-verifier.md`, `vite.config.ts`, `package.json`; create `factory/src/verifier.ts`.

- [ ] `verifierSettings()` reads frontmatter `{ provider: 'acp-claude'|'acp-codex'|'anthropic'|'openai-compatible', model?, baseUrl?, apiKeyEnv?, reasoningEffort? }`; `verifierEnv(source)` returns the env names that provider needs (`acp-claude`: Claude names; `acp-codex`: `OPENAI_API_KEY`; `anthropic`: `ANTHROPIC_API_KEY`; `openai-compatible`: `apiKeyEnv`), and `verifierFiles()` (`acp-codex` → codex auth.json).
- [ ] `e2e.config.ts` builds `agents.default` from it: `executor: claudeCode({model, system})` / `codex(...)` / `model: anthropic(model)` / `createOpenAICompatible({name, baseURL, apiKey})(model)`; drop `e2bBrowsers`.
- [ ] `vite.config.ts`: drop `allowedHosts`.
- [ ] deps: remove `e2b`, `@e2e-dev/e2b`, `@anthropic-ai/claude-agent-sdk`; add `@agentclientprotocol/sdk`, `@agentclientprotocol/claude-agent-acp`, `@e2e-dev/acp`, `@ai-sdk/anthropic`, `@ai-sdk/openai-compatible`, `@modelcontextprotocol/sdk` if used. `pnpm install`.
- [ ] Test: `verifierEnv` per provider. Run whole `pnpm test:e2e` locally.
- [ ] Commit.

### Task 7: CLI doctor/smoke/cleanup, CI, docs

**Files:** Modify `factory/src/cli.ts`, `.github/workflows/factory.yml`, `.github/workflows/ci.yml`, `.env.example`, `README.md`, `AGENTS.md`, prompts; `factory/src/trace/otel.ts` (`sandbox.id` attribute; Claude OTel env only for `claude` harness).

- [ ] doctor: driver check (`docker info`, image exists) or local warning; per role: harness exists in config, command present in image (`docker run --rm image which <cmd>`), at least one auth source (env or file); verifier auth; GitHub repo.
- [ ] smoke: works for both drivers; copies verifier env/files.
- [ ] cleanup: `docker rm -f $(docker ps -aq --filter label=factory=1)`.
- [ ] CI: `factory.yml` builds image (`pnpm factory template`) then runs; secrets `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `OPENAI_API_KEY`. `ci.yml` same for verifier.
- [ ] Docs: README sections «Sandboxes», «Agent runtimes», «Keys or subscriptions» inside existing headings (readme test pins the H2 outline); readme tests pass.
- [ ] Grep check from Global Constraints returns nothing.
- [ ] Commit.

### Task 8: Verify, fork, PR

- [ ] `pnpm check`, `pnpm test:e2e`.
- [ ] `pnpm factory template`, `pnpm factory doctor`, `pnpm factory smoke` on docker with available subscription (Claude OAuth token if present, else Codex login via `acp-codex` verifier).
- [ ] Final whole-branch review by a fresh subagent; fix findings.
- [ ] `gh repo fork e2e-inc/e2e-software-factory --remote-name fork --clone=false`; push `vendor-neutral`; `gh pr create --repo <user>/e2e-software-factory --base main --head vendor-neutral`.
