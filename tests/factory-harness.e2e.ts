import { readFileSync } from 'node:fs';
import { test, expect } from 'e2e';
import { harnessEnv, resolveHarness, signIn } from '../factory/src/harness.ts';
import { loadAgentPrompt } from '../factory/src/prompts.ts';
import { promptVars } from '../factory/src/testing.ts';
import { verifierEnv, verifierSettings } from '../factory/src/verifier.ts';
import factoryConfig from '../factory.config.ts';

test.describe('harness env', { tags: ['factory'] }, () => {
  const source = {
    ANTHROPIC_API_KEY: 'sk-ant',
    CLAUDE_CODE_OAUTH_TOKEN: 'oauth',
    OPENCODE_MODEL: 'x',
    OPENCODE_CONFIG: 'y',
    UNRELATED: 'nope',
    GITHUB_TOKEN: 'ghp',
    FACTORY_GITHUB_TOKEN: 'ghp2',
    GH_TOKEN: 'ghp3',
  };

  test('forwards only the listed names that are set', () => {
    const env = harnessEnv({ env: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'MISSING'] }, source);

    expect(env).toEqual({ ANTHROPIC_API_KEY: 'sk-ant', CLAUDE_CODE_OAUTH_TOKEN: 'oauth' });
  });

  test('forwards every variable a PREFIX_* pattern matches', () => {
    const env = harnessEnv({ env: ['OPENCODE_*'] }, source);

    expect(env).toEqual({ OPENCODE_MODEL: 'x', OPENCODE_CONFIG: 'y' });
  });

  test('never forwards GitHub or Actions tokens, even when listed or matched by a pattern', () => {
    const tokens = {
      ...source,
      GITHUB_PAT: 'pat',
      GH_ENTERPRISE_TOKEN: 'ghe',
      MY_GITHUB_TOKEN: 'mine',
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'oidc',
    };
    const listed = harnessEnv({ env: Object.keys(tokens).filter((name) => /GITHUB|GH_|ACTIONS/.test(name)) }, tokens);
    const matched = harnessEnv({ env: ['G*', 'FACTORY_*', 'MY_*', 'ACTIONS_*'] }, tokens);

    expect(listed).toEqual({});
    expect(matched).toEqual({});
  });

  test('refuses a pattern that is not a name or PREFIX_*, such as a bare *', () => {
    for (const pattern of ['*', '*_TOKEN', 'A*B']) {
      let message = '';
      try {
        harnessEnv({ env: [pattern] }, source);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain(`"${pattern}"`);
    }
  });
});

test.describe('agent settings', { tags: ['factory'] }, () => {
  const vars = promptVars(factoryConfig, {});

  test('every role runs on Codex by default, on models a ChatGPT subscription offers', () => {
    const models = {
      planner: 'gpt-6.2-sol',
      implementer: 'gpt-6.2-sol',
      reviewer: 'gpt-6.2-astra',
      merger: 'gpt-6.2-sol',
    };
    for (const role of ['planner', 'implementer', 'reviewer', 'merger'] as const) {
      const agent = loadAgentPrompt(role, vars);

      expect(agent.harness).toBe('codex');
      expect(agent.model).toBe(models[role]);
      expect(resolveHarness(factoryConfig, agent).command).toEqual(['codex-acp']);
    }
  });

  test('only the planner is read-only', () => {
    expect(loadAgentPrompt('planner', vars).readOnly).toBe(true);
    expect(loadAgentPrompt('implementer', vars).readOnly).toBeFalsy();
    expect(loadAgentPrompt('reviewer', vars).readOnly).toBeFalsy();
    expect(loadAgentPrompt('merger', vars).readOnly).toBeFalsy();
  });

  test('a role naming an unknown harness fails with the names it could use', () => {
    let message = 'no error';
    try {
      resolveHarness(factoryConfig, { harness: 'nope', name: 'planner' });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain('nope');
    expect(message).toContain('claude, codex, opencode');
  });
});

test.describe('e2e verifier', { tags: ['factory'] }, () => {
  test('E2E_VERIFIER_PROVIDER picks another provider without editing the prompt, as CI does', () => {
    expect(verifierSettings(undefined, { E2E_VERIFIER_PROVIDER: 'acp-claude' }).provider).toBe('acp-claude');
    expect(verifierSettings(undefined, {}).provider).toBe('acp-codex');
    expect(
      verifierSettings(undefined, { E2E_VERIFIER_PROVIDER: 'acp-codex', E2E_VERIFIER_MODEL: 'gpt-6.2-sol' }).model,
    ).toBe('gpt-6.2-sol');
    let message = '';
    try {
      verifierSettings(undefined, { E2E_VERIFIER_PROVIDER: 'gpt' });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('acp-codex');
  });

  const source = {
    ANTHROPIC_API_KEY: 'sk-ant',
    CLAUDE_CODE_OAUTH_TOKEN: 'oauth',
    OPENAI_API_KEY: 'sk-openai',
    MY_PROVIDER_KEY: 'sk-mine',
    GITHUB_TOKEN: 'ghp',
  };

  test('runs on Codex over ACP by default, so a ChatGPT subscription is enough', () => {
    expect(verifierSettings(undefined, {}).provider).toBe('acp-codex');
    expect(verifierSettings(undefined, {}).model).toBe('gpt-6.2-sol');
  });

  test('acp-claude gets the Claude key or subscription token and nothing else', () => {
    expect(verifierEnv({ provider: 'acp-claude' }, source)).toEqual({
      ANTHROPIC_API_KEY: 'sk-ant',
      CLAUDE_CODE_OAUTH_TOKEN: 'oauth',
    });
  });

  test('acp-codex gets the OpenAI key', () => {
    expect(verifierEnv({ provider: 'acp-codex' }, source)).toEqual({ OPENAI_API_KEY: 'sk-openai' });
  });

  test('openai-compatible gets only the variable its apiKeyEnv names', () => {
    const env = verifierEnv(
      { provider: 'openai-compatible', baseUrl: 'https://llm.example/v1', apiKeyEnv: 'MY_PROVIDER_KEY', model: 'm' },
      source,
    );

    expect(env).toEqual({ MY_PROVIDER_KEY: 'sk-mine' });
  });

  test('openai-compatible without baseUrl or model fails by name', () => {
    let message = 'no error';
    try {
      verifierSettings({ provider: 'openai-compatible' });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain('baseUrl');
  });
});

test.describe('doctor sign-in', { tags: ['factory'] }, () => {
  const claude = factoryConfig.harnesses.claude!;

  test('names what a harness signs in with', () => {
    expect(signIn(claude, 'docker', { CLAUDE_CODE_OAUTH_TOKEN: 'oauth-token' })).toBe(
      'signs in with CLAUDE_CODE_OAUTH_TOKEN',
    );
  });

  test('fails in a container when nothing is forwarded, naming what would work', () => {
    let message = '';
    try {
      signIn(claude, 'docker', {});
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('no sign-in');
    expect(message).toContain('CLAUDE_CODE_OAUTH_TOKEN');
  });

  test('on the local driver, falls back to the login of the runtime on this machine', () => {
    expect(signIn(claude, 'local', {})).toContain('your own login');
  });
});

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test.describe('telemetry', { tags: ['factory'] }, () => {
  test('every place the factory runs e2e turns its usage telemetry off', () => {
    expect(read('factory/template/Dockerfile')).toMatch(/^ENV E2E_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1$/m);
    expect(read('factory/src/agent.ts')).toContain("E2E_TELEMETRY_DISABLED: '1'");
    for (const workflow of ['.github/workflows/ci.yml', '.github/workflows/factory.yml']) {
      expect(read(workflow)).toMatch(/^env:\n {2}E2E_TELEMETRY_DISABLED: '1'\n {2}DO_NOT_TRACK: '1'$/m);
    }
  });
});

test.describe('CI and the model limit', { tags: ['factory'] }, () => {
  test('commits the replay cache, and runs only tests without agent steps when only docs changed', () => {
    const ci = read('.github/workflows/ci.yml');

    expect(read('.gitignore')).not.toMatch(/^\.e2e\/cache\/$/m);
    expect(ci).toContain(
      "pnpm test:e2e ${{ steps.changes.outputs.docs_only == 'true' && '--tag docs,factory' || '' }}",
    );
    expect(ci).toContain("if: steps.changes.outputs.docs_only != 'true'");
  });

  test('counts only top-level Markdown and docs/ as documentation, not prompts', () => {
    const ci = read('.github/workflows/ci.yml');
    const pattern = new RegExp(ci.match(/grep -qvE '([^']+)'/)![1]!);

    for (const path of ['README.md', 'roadmap.md', 'docs/guide.md']) expect(pattern.test(path), path).toBe(true);
    for (const path of [
      'factory/prompts/e2e-verifier.md',
      '.agents/skills/e2e/SKILL.md',
      'src/main.ts',
      'tests/todos.e2e.ts',
    ]) {
      expect(pattern.test(path), path).toBe(false);
    }
  });
});
