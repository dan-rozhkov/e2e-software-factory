import { defineFactoryConfig } from './factory/src/config.ts';

export default defineFactoryConfig({
  baseBranch: 'main',
  label: 'factory',
  sandbox: {
    // `docker` gives each agent its own container; `local` runs in a temporary directory on this machine.
    driver: 'docker',
    image: 'e2e-factory',
    cpus: 4,
    memory: '8g',
    repoDir: 'repo',
    setup: ['pnpm install --frozen-lockfile'],
  },
  // Agent runtimes. Each speaks the Agent Client Protocol on stdio; a role picks one with
  // `harness:` in factory/prompts/<role>/system.md. Add any other ACP agent the same way.
  harnesses: {
    // Claude Code: ANTHROPIC_API_KEY, or a Claude subscription token from `claude setup-token`.
    claude: {
      command: ['claude-agent-acp'],
      install: 'npm install -g @agentclientprotocol/claude-agent-acp@0.117.0',
      env: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL'],
    },
    // Codex: OPENAI_API_KEY, or a ChatGPT subscription saved by `codex login`.
    codex: {
      command: ['codex-acp'],
      install: 'npm install -g @agentclientprotocol/codex-acp@2.13.0',
      env: ['OPENAI_API_KEY', 'OPENAI_BASE_URL'],
      files: [{ from: '~/.codex/auth.json', to: '~/.codex/auth.json', optional: true }],
    },
    // OpenCode: any provider it supports, OpenAI-compatible endpoints included (factory/harness/opencode.json),
    // with API keys or logins saved by `opencode auth login`.
    opencode: {
      command: ['opencode', 'acp'],
      install: 'npm install -g opencode-ai@1.19.6',
      env: ['OPENCODE_*', 'OPENAI_API_KEY', 'OPENAI_COMPATIBLE_API_KEY', 'OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY'],
      files: [
        { from: '~/.local/share/opencode/auth.json', to: '~/.local/share/opencode/auth.json', optional: true },
        { from: 'factory/harness/opencode.json', to: '~/.config/opencode/opencode.json', optional: true },
      ],
    },
  },
  checks: {
    lint: 'pnpm lint',
    format: 'pnpm fmt:check',
    typecheck: 'pnpm typecheck',
    // The factory's own tests on Vitest: no browser, no model, a few seconds.
    factory: 'pnpm test:factory',
  },
  // How agents test the app. `e2e` runs the e2e.dev runner; `browser-agent` runs Vitest with
  // @sideform/browser-agent. FACTORY_TESTING=e2e|browser-agent overrides `tool` for one run.
  testing: {
    tool: 'e2e',
    appPort: 5173,
    tools: {
      e2e: {
        label: 'e2e',
        command: 'pnpm test:e2e',
        liveCommand: 'pnpm test:e2e --no-cache',
        exploreCommand: 'pnpm test:e2e:explore',
        testFiles: 'tests/*.e2e.ts',
        mcp: { name: 'e2e', command: 'pnpm', args: ['exec', 'e2e', 'mcp'] },
        skill: '.agents/skills/e2e/SKILL.md',
        cacheDir: '.e2e/cache',
        artifacts: ['.e2e/report.json', '.e2e/results', '.e2e/summary.md'],
        // Agent steps run on the e2e verifier, which signs in with the credentials of its provider.
        env: [],
        verifier: true,
        prompts: 'factory/prompts/testing/e2e',
      },
      'browser-agent': {
        label: 'browser',
        command: 'pnpm test:agent',
        liveCommand: 'pnpm test:agent:live',
        exploreCommand: 'pnpm test:agent:explore',
        testFiles: 'tests/*.test.ts',
        mcp: { name: 'browser', command: 'pnpm', args: ['exec', 'browser-agent-mcp'] },
        skill: '.agents/skills/browser-agent/SKILL.md',
        cacheDir: '.browser-agent/cache',
        artifacts: ['.browser-agent/results'],
        // The model behind agent steps: an OpenRouter key, or any OpenAI-compatible endpoint.
        // Named one by one: BROWSER_AGENT_EXECUTABLE_PATH, _HEADLESS and _CACHE are host settings that would break the sandbox.
        env: [
          'OPENROUTER_API_KEY',
          'BROWSER_AGENT_API_KEY',
          'BROWSER_AGENT_BASE_URL',
          'BROWSER_AGENT_MODEL',
          'BROWSER_AGENT_JUDGE_MODEL',
        ],
        prompts: 'factory/prompts/testing/browser-agent',
      },
    },
  },
  limits: {
    checkAttempts: 3,
    reviewRounds: 3,
    ciWaitMs: 15 * 60 * 1000,
    // CI check names that must appear and pass before the merger may merge. Empty merges once no
    // check is pending or failing, even when no check ran. Pull requests opened with the default
    // GITHUB_TOKEN don't trigger CI, so list names only when FACTORY_GITHUB_TOKEN is set, e.g.
    // requiredChecks: ['Lint, format, typecheck', 'e2e'],
    requiredChecks: [],
    // Push the implementer's unfinished work every 5 minutes, so a stopped run loses little.
    checkpointMs: 5 * 60 * 1000,
    // An agent that hits its subscription's usage limit tries again every 10 minutes for up to 3 hours.
    usageLimitWaitMs: 3 * 60 * 60 * 1000,
    usageLimitRetryMs: 10 * 60 * 1000,
  },
  git: {
    branchPrefix: 'factory/',
    evidenceBranch: 'factory-evidence',
  },
  labels: {
    inProgress: 'factory:in-progress',
    done: 'factory:done',
    blocked: 'factory:blocked',
    needsInfo: 'factory:needs-info',
  },
});
