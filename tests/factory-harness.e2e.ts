import { test, expect } from 'e2e';
import { harnessEnv, resolveHarness } from '../factory/src/harness.ts';
import { loadAgentPrompt } from '../factory/src/prompts.ts';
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
    const env = harnessEnv({ command: ['x'], env: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'MISSING'] }, source);

    expect(env).toEqual({ ANTHROPIC_API_KEY: 'sk-ant', CLAUDE_CODE_OAUTH_TOKEN: 'oauth' });
  });

  test('forwards every variable a PREFIX_* pattern matches', () => {
    const env = harnessEnv({ command: ['x'], env: ['OPENCODE_*'] }, source);

    expect(env).toEqual({ OPENCODE_MODEL: 'x', OPENCODE_CONFIG: 'y' });
  });

  test('never forwards GitHub tokens, even when listed or matched by a pattern', () => {
    const listed = harnessEnv({ command: ['x'], env: ['GITHUB_TOKEN', 'FACTORY_GITHUB_TOKEN', 'GH_TOKEN'] }, source);
    const matched = harnessEnv({ command: ['x'], env: ['G*', 'FACTORY_*', '*'] }, source);

    expect(listed).toEqual({});
    expect(Object.keys(matched)).not.toContain('GITHUB_TOKEN');
    expect(Object.keys(matched)).not.toContain('GH_TOKEN');
    expect(Object.keys(matched)).not.toContain('FACTORY_GITHUB_TOKEN');
  });
});

test.describe('agent settings', { tags: ['factory'] }, () => {
  test('every role runs on Claude Code with Opus 5.5 by default', () => {
    for (const role of ['planner', 'implementer', 'reviewer', 'merger'] as const) {
      const agent = loadAgentPrompt(role);

      expect(agent.harness).toBe('claude');
      expect(agent.model).toBe('claude-opus-5-5');
      expect(resolveHarness(factoryConfig, agent).command).toEqual(['claude-agent-acp']);
    }
  });

  test('only the planner is read-only', () => {
    expect(loadAgentPrompt('planner').readOnly).toBe(true);
    expect(loadAgentPrompt('implementer').readOnly).toBeFalsy();
    expect(loadAgentPrompt('reviewer').readOnly).toBeFalsy();
    expect(loadAgentPrompt('merger').readOnly).toBeFalsy();
  });

  test('a role naming an unknown harness fails with the names it could use', () => {
    let message = 'no error';
    try {
      resolveHarness(factoryConfig, { harness: 'nope', name: 'planner', system: '' });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain('nope');
    expect(message).toContain('claude, codex, opencode');
  });
});
