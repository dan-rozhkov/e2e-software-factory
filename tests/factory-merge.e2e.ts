import { writeFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { test, expect } from 'e2e';
import type { AgentSession } from '../factory/src/agent.ts';
import type { CheckSummary, GitHub, Issue, PullRequest } from '../factory/src/github.ts';
import { Factory } from '../factory/src/pipeline.ts';
import type { Sandbox } from '../factory/src/sandbox/index.ts';
import type { MergeOutcome, Plan } from '../factory/src/schemas.ts';
import { Telemetry } from '../factory/src/trace/otel.ts';
import { RunTrace } from '../factory/src/trace/recorder.ts';
import { Workspace } from '../factory/src/workspace.ts';
import factoryConfig from '../factory.config.ts';

const approvedSha = 'a'.repeat(40);
const issue = { number: 12, title: 'Show the remaining count', body: '', html_url: '', state: 'open' } as Issue;
const plan = { title: 'Show the remaining count' } as Plan;

/** A sandbox that answers git commands and logs every command it runs. */
function fakeWorkspace(
  answers: Record<string, string> = {},
  pushRefusal = '',
): {
  workspace: Workspace;
  commands: string[];
  hostGit: string[][];
  killed: () => boolean;
} {
  const commands: string[] = [];
  const hostGit: string[][] = [];
  let killed = false;
  const sandbox: Sandbox = {
    id: 'fake',
    home: '/home/fake',
    toolsDir: '/opt/factory',
    async exec(command) {
      commands.push(command);
      const match = Object.entries(answers).find(([prefix]) => command.startsWith(prefix));
      return { exitCode: 0, stdout: match?.[1] ?? '', stderr: '' };
    },
    spawn() {
      const stream = new PassThrough();
      return {
        stdin: stream,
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
    async kill() {
      killed = true;
    },
  };
  const workspace = new Workspace(sandbox, factoryConfig, 'e2e-inc/e2e-software-factory', 'ghs_test', {
    hostGit: async (args) => {
      hostGit.push(args);
      // Host git writes the bundle it is asked for.
      if (args.includes('bundle')) writeFileSync(args[args.indexOf('-q') + 1]!, '');
      if (pushRefusal && args.includes('push')) {
        const message = pushRefusal;
        pushRefusal = '';
        return { exitCode: 1, stdout: '', stderr: message };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    },
  });
  return { workspace, commands, hostGit, killed: () => killed };
}

/** A GitHub whose pull request is mergeable at the approved commit; `mergeable` answers in turn, then stays. */
function fakeGitHub(mergeable: boolean[] = [true]) {
  let calls = 0;
  const merges: string[] = [];
  const github = {
    repo: 'e2e-inc/e2e-software-factory',
    token: 'ghs_test',
    async getPullRequest() {
      const ok = mergeable[Math.min(calls++, mergeable.length - 1)];
      return {
        number: 5,
        merged: merges.length > 0,
        mergeable: ok,
        mergeable_state: ok ? 'clean' : 'dirty',
        head: { sha: approvedSha },
        html_url: '',
        state: 'open',
      } as unknown as PullRequest;
    },
    async checks(): Promise<CheckSummary> {
      return { passed: [], failed: [], pending: [] } as unknown as CheckSummary;
    },
    async mergePullRequest(_number: number, sha: string) {
      merges.push(sha);
      return { sha: 'merged-sha' };
    },
    async comment() {
      return { id: 1 };
    },
    async updateComment() {},
  } as unknown as GitHub;
  return { github, merges };
}

/** A merger that answers each prompt with the next decision, recording the prompts it got. */
function fakeMerger(decisions: MergeOutcome[]) {
  const prompts: { task: string; sameSession: boolean }[] = [];
  let closed = 0;
  const session = { id: 's1', close: () => closed++ } as unknown as AgentSession;
  const workspaces: Workspace[] = [];
  const runAgent = async (options: { task: string; session?: AgentSession; workspace: Workspace }) => {
    prompts.push({ task: options.task, sameSession: options.session === session });
    workspaces.push(options.workspace);
    const output = decisions.shift();
    if (!output) throw new Error('no more decisions');
    return { sessionId: 's1', output, session };
  };
  return { runAgent, prompts, closed: () => closed, workspaces };
}

function factoryWith(options: {
  github: GitHub;
  merger: ReturnType<typeof fakeMerger>;
  merge: Workspace;
  workspace?: Workspace;
}) {
  const trace = new RunTrace(
    {
      id: `merge-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      repo: 'e2e-inc/e2e-software-factory',
      issue: { number: 12, title: issue.title, url: '' },
    },
    new Telemetry(),
  );
  return new Factory(factoryConfig, options.github, issue, trace, {
    workspace: options.workspace ?? fakeWorkspace().workspace,
    plan,
    pullNumber: 5,
    runAgent: options.merger.runAgent as never,
    createWorkspace: async () => options.merge,
  });
}

test.describe('merger', { tags: ['factory'] }, () => {
  test('merges the approved commit once when the merger answers merge', async () => {
    const { github, merges } = fakeGitHub();
    const merger = fakeMerger([{ action: 'merge', reason: 'green' }]);
    const merge = fakeWorkspace();

    const merged = await factoryWith({ github, merger, merge: merge.workspace }).mergeStage(approvedSha);

    expect(merged).toBe(true);
    expect(merges).toEqual([approvedSha]);
    expect(merger.prompts[0]!.task).toContain(`"approvedSha": "${approvedSha}"`);
    expect(merger.closed()).toBe(1);
  });

  test('hands a refusal back to the merger in the same session, then merges', async () => {
    const { github, merges } = fakeGitHub([false, false, true]);
    const merger = fakeMerger([
      { action: 'merge', reason: 'looks fine' },
      { action: 'merge', reason: 'try again' },
    ]);

    const merged = await factoryWith({ github, merger, merge: fakeWorkspace().workspace }).mergeStage(approvedSha);

    expect(merged).toBe(true);
    expect(merges).toEqual([approvedSha]);
    expect(merger.prompts[1]!.task).toContain(
      'The factory did not merge: Refused: GitHub reports the pull request as dirty',
    );
    expect(merger.prompts[1]!.sameSession).toBe(true);
  });

  test('hands a GitHub error during the merge back to the merger, then merges', async () => {
    const { github, merges } = fakeGitHub();
    const merge = github.mergePullRequest.bind(github);
    let failures = 1;
    github.mergePullRequest = async (...args: Parameters<GitHub['mergePullRequest']>) => {
      if (failures-- > 0) throw new Error('GitHub 405: Base branch was modified. Review and try the merge again.');
      return merge(...args);
    };
    const merger = fakeMerger([
      { action: 'merge', reason: 'green' },
      { action: 'merge', reason: 'try again' },
    ]);

    const merged = await factoryWith({ github, merger, merge: fakeWorkspace().workspace }).mergeStage(approvedSha);

    expect(merged).toBe(true);
    expect(merges).toEqual([approvedSha]);
    expect(merger.prompts[1]!.task).toContain('Base branch was modified');
    expect(merger.prompts[1]!.sameSession).toBe(true);
  });

  test('hands a refused push of the merger commit back to the merger', async () => {
    const { github, merges } = fakeGitHub();
    const merger = fakeMerger([
      { action: 'pushed', reason: 'brought the branch up to date' },
      { action: 'merge', reason: 'merge as is' },
    ]);
    const merge = fakeWorkspace({ 'git rev-parse HEAD': 'b'.repeat(40) }, '! [rejected] (non-fast-forward)');

    const merged = await factoryWith({ github, merger, merge: merge.workspace }).mergeStage(approvedSha);

    expect(merged).toBe(true);
    expect(merges).toEqual([approvedSha]);
    expect(merger.prompts[1]!.task).toContain('non-fast-forward');
  });

  test('blocks the issue after three refused merges', async () => {
    const { github, merges } = fakeGitHub([false]);
    const merger = fakeMerger([
      { action: 'merge', reason: '1' },
      { action: 'merge', reason: '2' },
      { action: 'merge', reason: '3' },
    ]);

    const error = await factoryWith({ github, merger, merge: fakeWorkspace().workspace })
      .mergeStage(approvedSha)
      .then(
        () => undefined,
        (failure: Error) => failure,
      );

    expect(error?.message).toContain('refused 3 times');
    expect(merges).toEqual([]);
    expect(merger.prompts).toHaveLength(3);
  });

  test('pushes the merger commit without force and sends it back to review', async () => {
    const { github, merges } = fakeGitHub([false]);
    const merger = fakeMerger([{ action: 'pushed', reason: 'merged main in' }]);
    const merge = fakeWorkspace({ 'git rev-parse HEAD': 'b'.repeat(40) });
    const implementer = fakeWorkspace();

    const merged = await factoryWith({
      github,
      merger,
      merge: merge.workspace,
      workspace: implementer.workspace,
    }).mergeStage(approvedSha);

    const pushes = merge.hostGit.filter((args) => args.includes('push'));
    expect(merged).toBe(false);
    expect(merges).toEqual([]);
    expect(merge.commands.filter((command) => / push |ghs_test|extraheader/.test(command))).toEqual([]);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toContain('refs/factory/push:refs/heads/factory/12-show-the-remaining-count');
    expect(pushes[0]).not.toContain('--force');
    expect(implementer.commands.some((command) => command.startsWith('git reset --hard origin/'))).toBe(true);
  });

  test('sends pushed back to the merger when HEAD is still the approved commit', async () => {
    const { github, merges } = fakeGitHub([true]);
    const merger = fakeMerger([
      { action: 'pushed', reason: 'merged main in' },
      { action: 'merge', reason: 'green' },
    ]);
    const merge = fakeWorkspace({ 'git rev-parse HEAD': `${approvedSha}\n` });

    const merged = await factoryWith({ github, merger, merge: merge.workspace }).mergeStage(approvedSha);

    expect(merge.hostGit.filter((args) => args.includes('push'))).toEqual([]);
    expect(merger.prompts[1]!.task).toContain('no new commit');
    expect(merger.prompts[1]!.sameSession).toBe(true);
    expect(merged).toBe(true);
    expect(merges).toEqual([approvedSha]);
  });

  test('stops with the merger reason when it answers blocked', async () => {
    const { github, merges } = fakeGitHub([true]);
    const merger = fakeMerger([{ action: 'blocked', reason: 'CI check e2e failed' }]);

    const error = await factoryWith({ github, merger, merge: fakeWorkspace().workspace })
      .mergeStage(approvedSha)
      .then(
        () => undefined,
        (failure: Error) => failure,
      );

    expect(error?.message).toContain('CI check e2e failed');
    expect(merges).toEqual([]);
  });
});

test.describe('planner', { tags: ['factory'] }, () => {
  test('runs the read-only planner in a sandbox of its own and removes that sandbox', async () => {
    const { github } = fakeGitHub();
    Object.assign(github, { listIssueComments: async () => [], comment: async () => ({ id: 1 }) });
    const planOutput = {
      ...plan,
      actionable: true,
      summary: 's',
      approach: 'a',
      steps: [],
      files: [],
      acceptanceCriteria: [],
      verification: [],
      risks: [],
      question: '',
    };
    const planner = fakeMerger([planOutput as never]);
    const implementer = fakeWorkspace();
    const sandbox = fakeWorkspace();

    await factoryWith({
      github,
      merger: planner,
      merge: sandbox.workspace,
      workspace: implementer.workspace,
    }).planStage();

    expect(planner.workspaces).toEqual([sandbox.workspace]);
    expect(sandbox.killed()).toBe(true);
    expect(implementer.killed()).toBe(false);
    expect(implementer.commands).toEqual([]);
  });
});
