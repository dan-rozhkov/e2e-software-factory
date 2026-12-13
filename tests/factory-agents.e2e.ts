import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { test, expect } from 'e2e';
import type { FactoryConfig } from '../factory/src/config.ts';
import type { CheckSummary, GitHub, Issue, PullRequest } from '../factory/src/github.ts';
import { evidencePath, Factory, renderReview, reviewerCommands } from '../factory/src/pipeline.ts';
import { loadAgentPrompt, renderTask } from '../factory/src/prompts.ts';
import { promptVars } from '../factory/src/testing.ts';
import type { Sandbox } from '../factory/src/sandbox/index.ts';
import type { Implementation, Plan, Review } from '../factory/src/schemas.ts';
import { mergeWhenReady, type MergeState } from '../factory/src/tools.ts';
import { Telemetry } from '../factory/src/trace/otel.ts';
import { RunTrace } from '../factory/src/trace/recorder.ts';
import { Workspace } from '../factory/src/workspace.ts';
import factoryConfig from '../factory.config.ts';

test.describe('factory agents', { tags: ['factory'] }, () => {
  test('review findings reach the implementer', () => {
    const review: Review = {
      verdict: 'request_changes',
      summary: 'The remaining count ignores deleted todos.',
      checks: [
        { name: 'pnpm test:e2e --no-cache', passed: false, details: 'remaining.e2e.ts failed' },
        { name: 'pnpm check', passed: true, details: 'exit 0' },
      ],
      findings: [
        { severity: 'blocking', path: 'src/main.ts', line: 12, body: 'Recount after a todo is deleted.' },
        { severity: 'suggestion', path: '', line: 0, body: 'Name the status region.' },
      ],
      evidence: [],
    };

    const task = renderTask('implementer', 'fix-review', { review: renderReview(review, false, '') });

    expect(task).toContain('Changes requested');
    expect(task).toContain('The remaining count ignores deleted todos.');
    expect(task).toContain('❌ **pnpm test:e2e --no-cache**: remaining.e2e.ts failed');
    expect(task).toContain('**blocking** `src/main.ts:12`: Recount after a todo is deleted.');
    expect(task).toContain('**suggestion**: Name the status region.');
  });
});

test.describe('reviewer task', { tags: ['factory'] }, () => {
  const config: FactoryConfig = {
    ...factoryConfig,
    baseBranch: 'release/2.x',
    checks: { lint: 'pnpm lint:strict', types: 'pnpm types' },
    testing: {
      ...factoryConfig.testing,
      tool: 'e2e',
      tools: {
        ...factoryConfig.testing.tools,
        e2e: {
          ...factoryConfig.testing.tools.e2e,
          liveCommand: 'pnpm suite --no-cache',
          exploreCommand: 'pnpm probe:changed',
        },
      },
    },
  };

  test('renders the checks, the uncached suite, and explore scoped to the actual base branch', () => {
    const task = renderTask('reviewer', 'task', {
      issue: { number: 42, title: 'Add a filter', body: 'Filter the todos.' },
      plan: 'The plan.',
      implementation: { summary: 'Added a filter.' },
      baseBranch: config.baseBranch,
      headSha: 'abc1234',
      round: 1,
      previousReview: '(this is the first review)',
      evidenceDir: 'evidence',
      ...reviewerCommands(config, {}),
    });
    const suite = task.indexOf('`pnpm suite --no-cache`');
    const explore = task.indexOf('`pnpm probe:changed --changed-since origin/release/2.x`');

    expect(task).toContain('- `pnpm lint:strict`\n- `pnpm types`');
    expect(suite).toBeGreaterThan(-1);
    expect(explore).toBeGreaterThan(suite);
    expect(task).not.toContain('origin/main');
  });

  test('the default config explores with pnpm test:e2e:explore against origin/main', () => {
    const commands = reviewerCommands(factoryConfig, {});

    expect(commands.liveCommand).toBe('pnpm test:e2e --no-cache');
    expect(commands.exploreCommand).toBe('pnpm test:e2e:explore --changed-since origin/main');
  });

  test('reviewer instructions audit proof, review the diff, then explore adversarially', () => {
    const system = loadAgentPrompt('reviewer', promptVars(factoryConfig, {})).system;
    const step = (title: string) => system.indexOf(`**${title}`);

    expect(step('Run the checks yourself.')).toBeGreaterThan(-1);
    expect(step('Audit the tests against every acceptance criterion.')).toBeGreaterThan(
      step('Run the checks yourself.'),
    );
    expect(step('Review the diff')).toBeGreaterThan(step('Audit the tests against every acceptance criterion.'));
    expect(step('Explore what changed, adversarially.')).toBeGreaterThan(step('Review the diff'));
    expect(system).toContain('Missing or ineffective proof is **blocking**');
    expect(system).toContain('asserts nothing, asserts only the starting state, or would also pass on the base branch');
    expect(system).toContain('e2e explore --changed-since origin/<base>');
    expect(system).toContain('edge inputs, empty states, reloads, and flows the tests missed');
    expect(system).toContain('A confirmed defect in the changed behavior is **blocking**');
    expect(system).toContain('reproduction steps and the evidence');
    expect(system).toContain('not a blocker by itself');
  });
});

type Poll = { head?: string; checks: Partial<CheckSummary> };

/** A GitHub stand-in that answers each poll with the next scripted snapshot (the last one repeats) and logs merges. */
function scriptedGitHub(polls: Poll[]) {
  let index = -1;
  const merges: { number: number; sha: string; title: string }[] = [];
  const current = () => polls[Math.min(index, polls.length - 1)]!;
  const github = {
    async getPullRequest(number: number) {
      index++;
      return {
        number,
        state: 'open',
        merged: false,
        mergeable: true,
        mergeable_state: 'clean',
        head: { ref: 'factory/42-filter', sha: current().head ?? approvedSha },
      } as PullRequest;
    },
    async checks(): Promise<CheckSummary> {
      const { pending = [], failed = [], passed = [] } = current().checks;
      return { total: pending.length + failed.length + passed.length, pending, failed, passed };
    },
    async mergePullRequest(number: number, sha: string, title: string) {
      merges.push({ number, sha, title });
      return { sha: 'merged-sha' };
    },
  };
  return { github, merges, polls: () => index + 1 };
}

const approvedSha = 'approved-sha';
const required = ['Lint, format, typecheck', 'e2e'];

/** Runs the real merge gate against scripted polls, with a clock that the 20-second wait advances. */
async function merge(polls: Poll[], requiredChecks: string[] | undefined, ciWaitMs = 60_000) {
  const { github, merges, polls: pollCount } = scriptedGitHub(polls);
  let clock = 0;
  const state: MergeState = {};
  const result = await mergeWhenReady({
    github,
    pullNumber: 42,
    approvedSha,
    title: 'Add a filter',
    reason: 'approved and green',
    requiredChecks,
    ciWaitMs,
    state,
    now: () => clock,
    wait: async (ms) => {
      clock += ms;
    },
  });
  return { result, merges, polls: pollCount(), state };
}

test.describe('merge gate', { tags: ['factory'] }, () => {
  test('waits for every required check before merging the approved commit once', async () => {
    const { result, merges, polls, state } = await merge(
      [
        { checks: {} },
        { checks: { passed: ['CodeQL'] } },
        { checks: { passed: ['CodeQL', 'Lint, format, typecheck'], pending: ['e2e'] } },
        { checks: { passed: ['CodeQL', 'Lint, format, typecheck', 'e2e'] } },
      ],
      required,
    );

    expect(polls).toBe(4);
    expect(merges).toEqual([{ number: 42, sha: approvedSha, title: 'Add a filter (#42)' }]);
    expect(state.mergedSha).toBe('merged-sha');
    expect(result).toContain('Merged as merged-sha');
  });

  test('refuses on a failed check that is not in the required list', async () => {
    const { result, merges } = await merge([{ checks: { passed: required, failed: ['CodeQL (failure)'] } }], required);

    expect(merges).toEqual([]);
    expect(result).toBe('Refused: failing checks: CodeQL (failure).');
  });

  test('refuses by name when a required check never appears before the deadline', async () => {
    const { result, merges, polls } = await merge([{ checks: { passed: ['Lint, format, typecheck'] } }], required);

    expect(merges).toEqual([]);
    expect(polls).toBeGreaterThan(1);
    expect(result).toBe('Refused: required checks never reported: e2e.');
  });

  test('does not treat a check name containing a comma as two required names', async () => {
    const { result, merges } = await merge([{ checks: { passed: ['Lint', 'format', 'typecheck', 'e2e'] } }], required);

    expect(merges).toEqual([]);
    expect(result).toBe('Refused: required checks never reported: Lint, format, typecheck.');
  });

  test('refuses by name when a required check stays pending past the deadline', async () => {
    const { result, merges } = await merge(
      [{ checks: { passed: ['Lint, format, typecheck'], pending: ['e2e'] } }],
      required,
    );

    expect(merges).toEqual([]);
    expect(result).toBe('Refused: checks still pending: e2e.');
  });

  test('refuses when the head changes while it waits for checks', async () => {
    const { result, merges, polls } = await merge(
      [{ checks: { passed: ['Lint, format, typecheck'] } }, { head: 'pushed-sha', checks: { passed: required } }],
      required,
    );

    expect(polls).toBe(2);
    expect(merges).toEqual([]);
    expect(result).toBe(`Refused: head pushed-sha is not the approved commit ${approvedSha}.`);
  });

  test('merges with zero checks when requiredChecks is omitted', async () => {
    const { merges } = await merge([{ checks: {} }], undefined);

    expect(merges).toEqual([{ number: 42, sha: approvedSha, title: 'Add a filter (#42)' }]);
  });

  test('merges with zero checks when requiredChecks is empty', async () => {
    const { merges } = await merge([{ checks: {} }], []);

    expect(merges).toEqual([{ number: 42, sha: approvedSha, title: 'Add a filter (#42)' }]);
  });
});

const workflowPath = '.github/workflows/factory.yml';
const githubToken = 'ghs_testPublishToken123';
const basicAuth = Buffer.from(`x-access-token:${githubToken}`).toString('base64');
const issue9: Issue = {
  number: 9,
  title: 'Let the factory improve itself',
  body: 'After each run, file a follow-up for the factory.',
  state: 'open',
  html_url: 'https://github.com/e2e-inc/e2e-software-factory/issues/9',
  labels: [{ name: 'factory' }],
  user: { login: 'someone' },
};
const branch9 = 'factory/9-let-the-factory-improve-itself';
const repoUrl = 'https://github.com/e2e-inc/e2e-software-factory.git';

/** Git's stderr when GitHub refused the push of issue #9. */
const workflowRefusal = [
  `To ${repoUrl}`,
  ` ! [remote rejected] HEAD -> ${branch9} (refusing to allow a GitHub App to create or update workflow \`${workflowPath}\` without \`workflows\` permission)`,
  `error: failed to push some refs to '${repoUrl}'`,
].join('\n');
const protectedBranchRefusal = [
  `To ${repoUrl}`,
  ` ! [remote rejected] HEAD -> ${branch9} (protected branch hook declined)`,
  `error: failed to push some refs to '${repoUrl}'`,
].join('\n');

const publishPlan: Plan = {
  actionable: true,
  question: '',
  title: 'Let the factory improve itself',
  summary: 'File a follow-up after each run.',
  approach: 'Extend the factory.',
  steps: ['Change the factory.'],
  files: [workflowPath],
  acceptanceCriteria: ['A follow-up is filed.'],
  verification: ['A factory test.'],
  risks: [],
};
const publishImplementation: Implementation = {
  summary: 'Files a follow-up after each run.',
  changes: [{ path: workflowPath, description: 'Runs the follow-up.' }],
  tests: [],
  evidence: [],
  commands: [],
  notes: '',
};

/**
 * Runs the production publish stage and its failure handling with the sandbox and GitHub replaced at
 * their boundaries. The sandbox answers git commands and logs them; `push` decides how the
 * remote answers the push. GitHub logs every call.
 */
async function publish(push: { exitCode: number; stderr: string }) {
  const commands: string[] = [];
  const hostGit: string[][] = [];
  const sandbox: Sandbox = {
    id: 'sandbox-publish',
    home: '/home/pwuser',
    toolsDir: '/opt/factory',
    async exec(command: string) {
      commands.push(command);
      if (command === 'git diff --cached --quiet') return { exitCode: 1, stdout: '', stderr: '' };
      if (command === 'git rev-parse HEAD') return { exitCode: 0, stdout: 'abc1234def\n', stderr: '' };
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    spawn() {
      return {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        exited: new Promise(() => undefined),
        kill() {},
      };
    },
    async readFile() {
      return new Uint8Array();
    },
    async writeFile() {},
    async kill() {},
  };
  // The real Workspace runs the push, so its redaction of the token applies as in production.
  const workspace = new Workspace(sandbox, factoryConfig, 'e2e-inc/e2e-software-factory', githubToken, {
    // The host runs the push; GitHub's answer comes back on its stderr.
    hostGit: async (args) => {
      hostGit.push(args);
      return args.includes('push') ? { ...push, stdout: '' } : { exitCode: 0, stdout: '', stderr: '' };
    },
  });

  const calls: { method: string; args: unknown[] }[] = [];
  const comments: string[] = [];
  const record =
    (method: string, result: unknown = undefined) =>
    async (...args: unknown[]) => {
      calls.push({ method, args });
      return result;
    };
  const github = {
    repo: 'e2e-inc/e2e-software-factory',
    token: githubToken,
    findOpenPullRequest: record('findOpenPullRequest'),
    createPullRequest: record('createPullRequest', { number: 77, html_url: '' }),
    updatePullRequest: record('updatePullRequest'),
    removeLabel: record('removeLabel'),
    addLabels: record('addLabels'),
    closeIssue: record('closeIssue'),
    commitFiles: record('commitFiles'),
    async comment(_issue: number, body: string) {
      comments.push(body);
      return { id: 1 };
    },
    async updateComment(_id: number, body: string) {
      comments.push(body);
    },
  } as unknown as GitHub;

  const trace = new RunTrace(
    {
      id: `9-publish-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      repo: github.repo,
      issue: { number: issue9.number, title: issue9.title, url: issue9.html_url },
    },
    new Telemetry(),
  );
  const factory = new Factory(factoryConfig, github, issue9, trace, {
    workspace,
    plan: publishPlan,
    implementation: publishImplementation,
  });
  await factory.attempt(() => factory.publish());

  const publishStage = trace.data.stages.find((stage) => stage.name === 'publish');
  const saved = JSON.parse(readFileSync(`${trace.dir}/run.json`, 'utf8')) as RunTrace['data'];
  return {
    trace,
    saved,
    publishStage,
    commands,
    hostGit,
    calls,
    pullCalls: calls.filter((call) => /PullRequest/.test(call.method)).map((call) => call.method),
    labelsAdded: calls.filter((call) => call.method === 'addLabels').flatMap((call) => call.args[1] as string[]),
    issueClosed: calls.some((call) => call.method === 'closeIssue'),
    status: comments.at(-1) ?? '',
  };
}

const ok = { exitCode: 0, stderr: '' };

test.describe('publish', { tags: ['factory'] }, () => {
  test('a refused workflow push leaves the issue open and blocked without a pull request', async () => {
    const { pullCalls, labelsAdded, issueClosed, trace } = await publish({ exitCode: 1, stderr: workflowRefusal });

    expect(pullCalls).toEqual([]);
    expect(labelsAdded).toEqual(['factory:blocked']);
    expect(issueClosed).toBe(false);
    expect(trace.data.status).toBe('failed');
  });

  test('a refused workflow push ends the publish stage as failed with recovery steps in the trace', async () => {
    const { publishStage, saved } = await publish({ exitCode: 1, stderr: workflowRefusal });
    const savedStage = saved.stages.find((stage) => stage.name === 'publish');

    expect(publishStage?.status).toBe('failed');
    expect(publishStage?.endedAt).toBeDefined();
    expect(savedStage?.status).toBe('failed');
    expect(savedStage?.error).toContain(`GitHub refused to push \`${workflowPath}\``);
    expect(savedStage?.error).toContain('Workflows write permission');
    expect(savedStage?.error).toContain('`FACTORY_GITHUB_TOKEN`');
    expect(savedStage?.error).toContain('issue 9');
    expect(savedStage?.error).toContain('`pnpm factory run 9`');
    expect(savedStage?.error).not.toContain(githubToken);
    expect(savedStage?.error).not.toContain(basicAuth);
  });

  test('a refused workflow push shows a failed publish stage and recovery steps on the issue status', async () => {
    const { status } = await publish({ exitCode: 1, stderr: workflowRefusal });

    expect(status).toContain('### 🏭 Factory: Stopped');
    expect(status).toMatch(/\| ❌ publish \|.*GitHub refused to push \\?`\.github\/workflows\/factory\.yml/);
    expect(status).not.toContain('⏳ publish');
    expect(status).toContain('> To retry, a repository administrator sets the `FACTORY_GITHUB_TOKEN` secret');
    expect(status).toContain('fresh Factory workflow run on `main` for issue 9');
    expect(status).not.toContain(githubToken);
    expect(status).not.toContain(basicAuth);
  });

  test('a permitted workflow change is pushed intact and opens the pull request for review', async () => {
    const { commands, hostGit, calls, publishStage, trace, labelsAdded } = await publish(ok);
    const pushes = hostGit.filter((args) => args.includes('push'));
    const created = calls.find((call) => call.method === 'createPullRequest')?.args[0] as {
      head: string;
      base: string;
    };

    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toContain('--force');
    expect(pushes[0]).toContain(`refs/factory/push:refs/heads/${branch9}`);
    expect(commands.filter((command) => command.includes('.github/workflows'))).toEqual([]);
    expect(commands.filter((command) => /git (rm|reset|restore|checkout)/.test(command))).toEqual([]);
    expect(created).toMatchObject({ head: branch9, base: 'main' });
    expect(publishStage?.status).toBe('passed');
    expect(publishStage?.summary).toBe('abc1234def on #77');
    expect(trace.data.pullRequest?.number).toBe(77);
    expect(labelsAdded).toEqual([]);
  });

  test('an ordinary change pushes once and opens the pull request', async () => {
    const { commands, pullCalls, publishStage } = await publish(ok);

    expect(commands).toEqual([
      'git add -A',
      'git diff --cached --quiet',
      expect.stringMatching(/^git commit -q -m /),
      expect.stringMatching(/^git bundle create /),
      'git rev-parse HEAD',
    ]);
    expect(pullCalls).toEqual(['findOpenPullRequest', 'createPullRequest']);
    expect(publishStage?.status).toBe('passed');
  });

  test('an unrelated push rejection keeps its own reason without workflow token advice', async () => {
    const { publishStage, pullCalls, labelsAdded, status } = await publish({
      exitCode: 1,
      stderr: protectedBranchRefusal,
    });

    expect(publishStage?.status).toBe('failed');
    expect(publishStage?.error).toContain('protected branch hook declined');
    expect(publishStage?.error).not.toContain('FACTORY_GITHUB_TOKEN');
    expect(publishStage?.error).not.toContain('Workflows write');
    expect(publishStage?.error).not.toContain(basicAuth);
    expect(status).toContain('protected branch hook declined');
    expect(status).not.toContain('FACTORY_GITHUB_TOKEN');
    expect(pullCalls).toEqual([]);
    expect(labelsAdded).toEqual(['factory:blocked']);
  });
});

test.describe('workflow change guidance', { tags: ['factory', 'docs'] }, () => {
  test('the planner prefers the existing factory command over an unnecessary workflow edit', () => {
    const system = loadAgentPrompt('planner', promptVars(factoryConfig, {})).system;
    const section = system.slice(system.indexOf("# Changes to the factory's own workflow"));

    expect(section).toContain('Workflows write permission');
    expect(section).toContain('Prefer the existing `pnpm factory run` entry point');
    expect(section).toContain('Plans from earlier factory runs in the issue comments are context, not requirements.');
    expect(section).toContain('When the issue genuinely needs a workflow change, plan it');
    expect(section).not.toMatch(/#9\b|issue 9/);
  });

  test('the README tells an operator which secret and permission to set and how to rerun #9', () => {
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    const start = readme.indexOf('#### When GitHub refuses a workflow change');
    const section = readme.slice(start, readme.indexOf('\n### ', start));

    expect(start).toBeGreaterThan(readme.indexOf('### Run it from GitHub'));
    expect(section).toContain('`FACTORY_GITHUB_TOKEN` repository secret');
    expect(section).toContain('Workflows write permission');
    expect(section).toContain('`contents: write` or `actions: write` on the built-in `GITHUB_TOKEN` is no substitute');
    expect(section).toContain('dispatch the Factory workflow on `main` with the issue number (for example `9`)');
    expect(section).toContain('`pnpm factory run 9`');
    expect(section).toContain('does not resume the rejected push');
  });
});

test.describe('evidence paths', { tags: ['factory'] }, () => {
  test('accepts only files under evidence/ in the repository', () => {
    expect(evidencePath('evidence/after.png')).toBe('evidence/after.png');
    expect(evidencePath('./evidence/a b.webm')).toBe('evidence/a b.webm');
    for (const path of [
      '/home/pwuser/.codex/auth.json',
      'evidence/../.env',
      'src/main.ts',
      '~/.ssh/id_ed25519',
      'evidence',
    ]) {
      expect(evidencePath(path)).toBeUndefined();
    }
  });
});
