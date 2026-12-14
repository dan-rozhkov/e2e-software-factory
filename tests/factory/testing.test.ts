import { test, expect, describe } from 'vitest';
import { testingTool, withEnvOverrides } from '../../factory/src/config.ts';
import { reviewerCommands } from '../../factory/src/pipeline.ts';
import { loadAgentPrompt, renderTask, type AgentName } from '../../factory/src/prompts.ts';
import { promptVars, testingCredentials } from '../../factory/src/testing.ts';
import factoryConfig from '../../factory.config.ts';
import { readdirSync, readFileSync } from 'node:fs';
import { EXPLORE_DEFAULT_JUDGE_MODEL, modelFromEnv } from '@sideform/browser-agent/explore';

function failure(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  return 'no error';
}

/** The vendor part of an OpenRouter model id: `openai` of `openai/gpt-6-luna`. */
const family = (id: string | undefined) => id?.split('/')[0];

const e2e = {};
const browserAgent = { FACTORY_TESTING: 'browser-agent' };

/** Every system prompt and task template, rendered for the tool `env` picks. */
function renderAll(env: Record<string, string>): Record<string, string> {
  const vars = promptVars(factoryConfig, env);
  const issue = { number: 42, title: 'Add a filter', body: 'Filter the todos.' };
  const tasks: [AgentName, string, Record<string, unknown>][] = [
    ['planner', 'task', { issue, discussion: '(none)', baseBranch: 'main' }],
    [
      'implementer',
      'task',
      {
        issue,
        plan: 'The plan.',
        branch: 'factory/42',
        baseBranch: 'main',
        evidenceDir: 'evidence',
        checks: '- `pnpm lint`',
        resume: '',
      },
    ],
    ['implementer', 'fix-checks', { problems: 'lint failed' }],
    ['implementer', 'fix-review', { review: 'Changes requested' }],
    [
      'reviewer',
      'task',
      {
        issue,
        plan: 'The plan.',
        implementation: { summary: 'Added a filter.' },
        baseBranch: 'main',
        headSha: 'abc1234',
        round: 1,
        previousReview: '(this is the first review)',
        evidenceDir: 'evidence',
        ...reviewerCommands(factoryConfig, env),
      },
    ],
    [
      'merger',
      'task',
      {
        pullNumber: 7,
        branch: 'factory/42',
        baseBranch: 'main',
        approvedSha: 'abc1234',
        status: '{}',
        checks: '- `pnpm lint`',
      },
    ],
    ['merger', 'retry', { refusal: 'not mergeable', status: '{}' }],
  ];
  const rendered: Record<string, string> = {};
  for (const role of ['planner', 'implementer', 'reviewer', 'merger'] as const)
    rendered[`${role}/system`] = loadAgentPrompt(role, vars).system;
  for (const [role, template, taskVars] of tasks)
    rendered[`${role}/${template}`] = renderTask(role, template, { ...vars, ...taskVars });
  return rendered;
}

describe('testing tool switch', () => {
  test('the factory tests with e2e by default', () => {
    const tool = testingTool(factoryConfig, {});

    expect(factoryConfig.testing.tool).toBe('e2e');
    expect(tool.name).toBe('e2e');
    expect(tool.mcp.name).toBe('e2e');
    expect(testingTool(factoryConfig, { FACTORY_TESTING: '' }).name).toBe('e2e');
  });

  test('FACTORY_TESTING switches to browser-agent without editing the config', () => {
    const tool = testingTool(factoryConfig, browserAgent);

    expect(tool.name).toBe('browser-agent');
    expect(tool.mcp).toEqual({ name: 'browser', command: 'pnpm', args: ['exec', 'browser-agent-mcp'] });
    expect(reviewerCommands(factoryConfig, browserAgent)).toEqual({
      checks: '- `pnpm lint`\n- `pnpm fmt:check`\n- `pnpm typecheck`\n- `pnpm test:factory`',
      liveCommand: 'pnpm test:agent:live',
      exploreCommand: 'pnpm test:agent:explore --changed-since origin/main',
    });
  });

  test('FACTORY_BASE_BRANCH points one run at another base branch', () => {
    expect(withEnvOverrides(factoryConfig, {}).baseBranch).toBe('main');
    expect(withEnvOverrides(factoryConfig, { FACTORY_BASE_BRANCH: ' ab/e2e ' }).baseBranch).toBe('ab/e2e');
    expect(withEnvOverrides(factoryConfig, { FACTORY_BASE_BRANCH: '' }).baseBranch).toBe('main');
  });

  test('an unknown FACTORY_TESTING value fails and names the tools it could be', () => {
    expect(failure(() => testingTool(factoryConfig, { FACTORY_TESTING: 'playwright' }))).toBe(
      'FACTORY_TESTING must be one of e2e, browser-agent, not "playwright"',
    );
    expect(failure(() => promptVars(factoryConfig, { FACTORY_TESTING: 'playwright' }))).toContain('FACTORY_TESTING');
    expect(failure(() => testingTool({ testing: { ...factoryConfig.testing, tool: 'cypress' as 'e2e' } }, {}))).toBe(
      'testing.tool in factory.config.ts must be one of e2e, browser-agent, not "cypress"',
    );
  });

  test('browser-agent forwards its model settings and nothing of the e2e verifier', () => {
    const source = {
      OPENROUTER_API_KEY: 'sk-or',
      BROWSER_AGENT_MODEL: 'deepseek/deepseek-v4.1-flash',
      BROWSER_AGENT_JUDGE_MODEL: 'off',
      OPENAI_API_KEY: 'sk-openai',
      GITHUB_TOKEN: 'ghs_secret',
    };
    const credentials = testingCredentials(testingTool(factoryConfig, browserAgent), source);

    expect(credentials.env).toEqual({
      OPENROUTER_API_KEY: 'sk-or',
      BROWSER_AGENT_MODEL: 'deepseek/deepseek-v4.1-flash',
      BROWSER_AGENT_JUDGE_MODEL: 'off',
    });
    expect(credentials.files).toEqual([]);
  });

  // The agent tests and explore take their models from modelFromEnv (tests/support/agent.ts, the explore bin).
  test('browser-agent judges passes with a model of another family unless the judge is set or off', async () => {
    const unset = await modelFromEnv({ OPENROUTER_API_KEY: 'sk-or' });
    expect(unset.judgeId).toBe(EXPLORE_DEFAULT_JUDGE_MODEL);
    expect(unset.judge).toBeDefined();
    expect(family(unset.judgeId)).not.toBe(family(unset.modelId));
    // An unset GitHub variable reaches CI as an empty string: it keeps the default judge.
    expect((await modelFromEnv({ OPENROUTER_API_KEY: 'sk-or', BROWSER_AGENT_JUDGE_MODEL: '' })).judgeId).toBe(
      EXPLORE_DEFAULT_JUDGE_MODEL,
    );
    expect((await modelFromEnv({ OPENROUTER_API_KEY: 'sk-or', BROWSER_AGENT_JUDGE_MODEL: 'google/x' })).judgeId).toBe(
      'google/x',
    );
    const off = await modelFromEnv({ OPENROUTER_API_KEY: 'sk-or', BROWSER_AGENT_JUDGE_MODEL: 'off' });
    expect(off.model).toBeDefined();
    expect(off.judge).toBeUndefined();
  });

  // browse_open_test hands the page fixture a page whose context has no baseURL and must stay open.
  test('the app tests can run under browse_open_test', () => {
    const fixture = readFileSync(new URL('../support/agent.ts', import.meta.url), 'utf8');
    expect(fixture).toContain('await attachToOpenTest()');
    expect(fixture).toContain('await page.goto(appUrl)');
    expect(fixture).toContain('await attached.detach()');

    const dir = new URL('../', import.meta.url);
    for (const file of readdirSync(dir).filter((name) => name.endsWith('.test.ts')))
      expect(readFileSync(new URL(file, dir), 'utf8'), file).not.toMatch(/\.goto\(\s*['"`]\//);
  });

  test('every prompt renders without a leftover placeholder for both tools', () => {
    for (const env of [e2e, browserAgent]) {
      for (const [name, text] of Object.entries(renderAll(env))) {
        expect(text, `${name} (${testingTool(factoryConfig, env).name})`).not.toContain('{{');
        expect(text.length, name).toBeGreaterThan(0);
      }
    }
  });

  test('browser-agent prompts send agents to the browser MCP server, the Vitest suite, and its skill', () => {
    const prompts = renderAll(browserAgent);
    const all = Object.values(prompts).join('\n');

    expect(prompts['implementer/system']).toContain('`pnpm test:agent:live`');
    expect(prompts['implementer/system']).toContain('You have the `browser` MCP server');
    expect(prompts['implementer/system']).toContain('save_screenshot({ path: "evidence/<name>.png" })');
    expect(prompts['implementer/system']).toContain('`.browser-agent/cache/`');
    expect(prompts['implementer/system']).toContain('browse_open_test({ file: "tests/<name>.test.ts", line })');
    expect(prompts['implementer/system']).toContain('`cache: "replay"`');
    expect(prompts['reviewer/system']).toContain('browse_open_test');
    expect(prompts['reviewer/system']).toContain('`inconclusive`, not a pass');
    expect(prompts['implementer/task']).toContain('`pnpm test:agent:live`');
    expect(prompts['reviewer/system']).toContain('`pnpm test:agent:live`');
    expect(prompts['reviewer/system']).toContain('.browser-agent/results/explore/report.md');
    expect(prompts['reviewer/task']).toContain('- `pnpm test:agent:live`');
    expect(prompts['reviewer/task']).toContain('`pnpm test:agent:explore --changed-since origin/main`');
    expect(all).toContain('.agents/skills/browser-agent/SKILL.md');
    expect(all).not.toContain('.agents/skills/e2e');
    expect(all).not.toContain('--no-cache');
    expect(all).not.toContain('e2e.config.ts');
  });

  test('e2e prompts keep the e2e skill, the uncached run, and the e2e MCP server', () => {
    const prompts = renderAll(e2e);
    const all = Object.values(prompts).join('\n');

    expect(prompts['implementer/system']).toContain('`.agents/skills/e2e/SKILL.md`');
    expect(prompts['implementer/system']).toContain('You have the `e2e` MCP server');
    expect(prompts['implementer/task']).toContain('`pnpm test:e2e --no-cache`');
    expect(prompts['reviewer/system']).toContain('the whole e2e suite with `--no-cache`');
    expect(prompts['reviewer/task']).toContain('- `pnpm test:e2e --no-cache`');
    expect(prompts['reviewer/task']).toContain('`pnpm test:e2e:explore --changed-since origin/main`');
    expect(all).not.toContain('browser-agent');
    expect(all).not.toContain('test:agent');
  });
});
