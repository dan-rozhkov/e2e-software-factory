import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from 'e2e';
import { AgentError, type runAgent } from '../factory/src/agent.ts';
import type { FactoryConfig } from '../factory/src/config.ts';
import type { GitHub, Issue } from '../factory/src/github.ts';
import { Factory } from '../factory/src/pipeline.ts';
import type { Plan } from '../factory/src/schemas.ts';
import { Telemetry } from '../factory/src/trace/otel.ts';
import { RunTrace } from '../factory/src/trace/recorder.ts';
import { staleContainers } from '../factory/src/sandbox/docker.ts';
import { LocalSandbox } from '../factory/src/sandbox/local.ts';
import type { ExecOptions, ExecResult, Sandbox } from '../factory/src/sandbox/index.ts';
import { Workspace } from '../factory/src/workspace.ts';
import factoryConfig from '../factory.config.ts';

const config: FactoryConfig = { ...factoryConfig, sandbox: { ...factoryConfig.sandbox, driver: 'local' } };
const token = 'ghs_secret_token';

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(check: () => boolean, ms = 3000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return check();
}

test.describe('local sandbox', { tags: ['factory'] }, () => {
  test('gives each sandbox its own app port, so a review never reuses another dev server', async () => {
    const first = await LocalSandbox.create();
    const second = await LocalSandbox.create();
    try {
      const a = new Workspace(first, config, 'local/test', '');
      const b = new Workspace(second, config, 'local/test', '');

      expect(a.appPort).not.toBe(b.appPort);
      expect(a.appUrl).toBe(`http://127.0.0.1:${a.appPort}`);
    } finally {
      await first.kill();
      await second.kill();
    }
  });

  test('stops the processes its commands left running when it is removed', async () => {
    const sandbox = await LocalSandbox.create();
    const background = Number((await sandbox.exec('sleep 300 >/dev/null 2>&1 & echo $!')).stdout.trim());
    const spawned = sandbox.spawn(['bash', '-c', 'sleep 300 & echo $!; wait'], { cwd: sandbox.root, env: {} });
    const child = await new Promise<number>((resolve) =>
      spawned.stdout.once('data', (chunk: Buffer) => resolve(Number(chunk.toString().trim()))),
    );

    expect(alive(background)).toBe(true);
    expect(alive(child)).toBe(true);
    await sandbox.kill();

    expect(await waitFor(() => !alive(background))).toBe(true);
    expect(await waitFor(() => !alive(child))).toBe(true);
    expect(
      await Promise.race([spawned.exited.then(() => true), new Promise((r) => setTimeout(() => r(false), 3000))]),
    ).toBe(true);
  });

  test('never overwrites an existing file outside the sandbox, such as your own dotfiles', async () => {
    const sandbox = await LocalSandbox.create();
    const outside = mkdtempSync(join(tmpdir(), 'factory-home-'));
    const mine = join(outside, 'config.json');
    writeFileSync(mine, 'mine');
    try {
      const failure = await sandbox.writeFile(mine, new TextEncoder().encode('theirs')).then(
        () => undefined,
        (error: Error) => error,
      );
      await sandbox.writeFile(mine, new TextEncoder().encode('mine'));
      await sandbox.writeFile(join(outside, 'new.json'), new TextEncoder().encode('new'));

      expect(failure?.message).toContain(mine);
      expect(readFileSync(mine, 'utf8')).toBe('mine');
      expect(readFileSync(join(outside, 'new.json'), 'utf8')).toBe('new');
    } finally {
      rmSync(outside, { recursive: true, force: true });
      await sandbox.kill();
    }
  });
});

/** Wraps a sandbox and logs every command and file it is given. */
function recorded(sandbox: LocalSandbox): { sandbox: Sandbox; seen: string[] } {
  const seen: string[] = [];
  const wrapper: Sandbox = {
    id: sandbox.id,
    home: sandbox.home,
    workdir: sandbox.workdir,
    toolsDir: sandbox.toolsDir,
    appPort: sandbox.appPort,
    exec(command: string, options?: ExecOptions): Promise<ExecResult> {
      seen.push(command, JSON.stringify(options?.env ?? {}));
      return sandbox.exec(command, options);
    },
    spawn: (argv, options) => {
      seen.push(argv.join(' '), JSON.stringify(options.env));
      return sandbox.spawn(argv, options);
    },
    readFile: (path) => sandbox.readFile(path),
    writeFile: (path, content) => {
      seen.push(path, Buffer.from(content).toString('latin1'));
      return sandbox.writeFile(path, content);
    },
    kill: () => sandbox.kill(),
  };
  return { sandbox: wrapper, seen };
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();

test.describe('git remote', { tags: ['factory'] }, () => {
  test('clones, fetches, and pushes from the host: the token never enters the sandbox', async () => {
    const host = mkdtempSync(join(tmpdir(), 'factory-remote-'));
    const remote = join(host, 'remote.git');
    const seed = join(host, 'seed');
    git(host, 'init', '--bare', '-b', 'main', remote);
    mkdirSync(seed);
    git(seed, 'init', '-b', 'main');
    writeFileSync(join(seed, 'README.md'), 'one\n');
    git(seed, 'add', '.');
    git(seed, 'commit', '-m', 'one');
    git(seed, 'push', remote, 'main');

    const local = await LocalSandbox.create();
    const { sandbox, seen } = recorded(local);
    const workspace = new Workspace(sandbox, config, 'owner/repo', token, { remoteUrl: remote });
    try {
      await workspace.clone('main');
      await workspace.execOrThrow('git checkout -b factory/1-x');
      await workspace.execOrThrow(
        'echo two > README.md && git -c user.name=t -c user.email=t@t commit -qam two && mkdir -p .git/hooks && printf "#!/bin/sh\\nexit 1\\n" > .git/hooks/pre-push && chmod +x .git/hooks/pre-push',
      );
      await workspace.push('factory/1-x');

      writeFileSync(join(seed, 'README.md'), 'three\n');
      git(seed, 'commit', '-qam', 'three');
      git(seed, 'push', remote, 'main');
      await workspace.fetch('main');

      expect(git(remote, 'log', '-1', '--format=%s', 'factory/1-x')).toBe('two');
      expect((await workspace.execOrThrow('git log -1 --format=%s origin/main')).trim()).toBe('three');
      expect((await workspace.execOrThrow('git remote get-url origin')).trim()).toBe(
        'https://github.com/owner/repo.git',
      );
      expect(seen.join('\n')).not.toContain(token);
      expect(seen.join('\n')).not.toContain(Buffer.from(`x-access-token:${token}`).toString('base64'));
      expect(seen.join('\n')).not.toContain('extraheader');
      expect(readFileSync(join(workspace.repoDir, '.git/config'), 'utf8')).not.toContain(token);
    } finally {
      await workspace.kill();
      rmSync(host, { recursive: true, force: true });
    }
    expect(existsSync(local.root)).toBe(false);
  });

  test('a refused push fails with git’s reason and without the token', async () => {
    const host = mkdtempSync(join(tmpdir(), 'factory-remote-'));
    const remote = join(host, 'remote.git');
    git(host, 'init', '--bare', '-b', 'main', remote);
    writeFileSync(
      join(remote, 'hooks', 'pre-receive'),
      '#!/bin/sh\necho "protected branch hook declined" >&2\nexit 1\n',
      {
        mode: 0o755,
      },
    );
    const sandbox = await LocalSandbox.create();
    const workspace = new Workspace(sandbox, config, 'owner/repo', token, { remoteUrl: remote });
    try {
      await workspace.execOrThrow(
        `git init -q -b main ${workspace.repoDir} && cd ${workspace.repoDir} && echo x > a && git add a && git -c user.name=t -c user.email=t@t commit -qm x`,
        { cwd: '/' },
      );
      const failure = await workspace.push('main').then(
        () => undefined,
        (error: Error) => error,
      );

      expect(failure?.message).toContain('protected branch hook declined');
      expect(failure?.message).not.toContain(token);
    } finally {
      await workspace.kill();
      rmSync(host, { recursive: true, force: true });
    }
  });
});

test.describe('cleanup', { tags: ['factory'] }, () => {
  test('removes only containers whose factory process on this machine has ended', () => {
    const rows = ['aaa\tthis-host:100', 'bbb\tthis-host:200', 'ccc\tother-host:100', 'ddd\t'].join('\n');

    expect(staleContainers(rows, 'this-host', (pid) => pid === 100)).toEqual(['bbb', 'ddd']);
  });
});

/** A bare remote with one commit on main, and a working copy to push more from. */
function seededRemote() {
  const host = mkdtempSync(join(tmpdir(), 'factory-remote-'));
  const remote = join(host, 'remote.git');
  const seed = join(host, 'seed');
  git(host, 'init', '--bare', '-b', 'main', remote);
  mkdirSync(seed);
  git(seed, 'init', '-b', 'main');
  writeFileSync(join(seed, 'README.md'), 'one\n');
  writeFileSync(join(seed, 'old.txt'), 'old\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'one');
  git(seed, 'push', remote, 'main');
  return { host, remote, seed };
}

test.describe('checkpoints', { tags: ['factory'] }, () => {
  test('pushes the working tree without touching the agent’s index or HEAD, and restores it in a new sandbox', async () => {
    const { host, remote } = seededRemote();
    const first = new Workspace(await LocalSandbox.create(), config, 'owner/repo', token, { remoteUrl: remote });
    const second = new Workspace(await LocalSandbox.create(), config, 'owner/repo', token, { remoteUrl: remote });
    try {
      await first.clone('main');
      await first.execOrThrow('git checkout -q -b factory/1-x');
      await first.execOrThrow(
        'echo two > README.md && rm old.txt && echo staged > staged.txt && git add staged.txt && echo new > new.txt',
      );
      const status = await first.execOrThrow('git status --porcelain');
      const head = await first.execOrThrow('git rev-parse HEAD');

      expect(await first.checkpoint('factory/1-x')).toBe(true);
      expect(await first.execOrThrow('git status --porcelain')).toBe(status);
      expect(await first.execOrThrow('git rev-parse HEAD')).toBe(head);
      expect(git(remote, 'show', 'factory/1-x:README.md')).toBe('two');
      expect(git(remote, 'show', 'factory/1-x:new.txt')).toBe('new');
      expect(git(remote, 'show', 'factory/1-x:staged.txt')).toBe('staged');
      expect(git(remote, 'ls-tree', '--name-only', 'factory/1-x')).not.toContain('old.txt');
      expect(git(remote, 'rev-parse', 'factory/1-x~1')).toBe(head.trim());
      // Nothing changed since: no second push.
      expect(await first.checkpoint('factory/1-x')).toBe(false);

      await second.clone('main');
      await second.execOrThrow('git checkout -q -B factory/1-x');
      expect(await second.restoreCheckpoint('factory/1-x')).toBe(true);
      expect((await second.execOrThrow('cat README.md new.txt staged.txt')).trim()).toBe('two\nnew\nstaged');
      expect((await second.exec('test -e old.txt')).exitCode).not.toBe(0);
      expect(await second.execOrThrow('git rev-parse HEAD')).toBe(head);
      expect(await second.execOrThrow('git branch --show-current')).toBe('factory/1-x\n');
    } finally {
      await first.kill();
      await second.kill();
      rmSync(host, { recursive: true, force: true });
    }
  });

  test('does not restore a branch whose last commit is ordinary work', async () => {
    const { host, remote, seed } = seededRemote();
    git(seed, 'checkout', '-b', 'factory/1-x');
    writeFileSync(join(seed, 'README.md'), 'reviewed\n');
    git(seed, 'commit', '-qam', 'Reviewed work');
    git(seed, 'push', remote, 'factory/1-x');
    const workspace = new Workspace(await LocalSandbox.create(), config, 'owner/repo', token, { remoteUrl: remote });
    try {
      await workspace.clone('main');
      await workspace.execOrThrow('git checkout -q -B factory/1-x');

      expect(await workspace.restoreCheckpoint('factory/1-x')).toBe(false);
      expect((await workspace.execOrThrow('cat README.md')).trim()).toBe('one');
      expect(await workspace.restoreCheckpoint('factory/2-none')).toBe(false);
    } finally {
      await workspace.kill();
      rmSync(host, { recursive: true, force: true });
    }
  });

  test('a run the usage limit stops keeps the implementer’s work, and the next run continues it', async () => {
    const { host, remote } = seededRemote();
    const issue: Issue = {
      number: 4,
      title: 'Add a Clear completed button',
      body: 'Clear completed todos.',
      state: 'open',
      html_url: 'https://github.com/owner/repo/issues/4',
      labels: [{ name: 'factory' }],
      user: { login: 'someone' },
    };
    const branch = 'factory/4-add-a-clear-completed-button';
    const plan: Plan = {
      actionable: true,
      question: '',
      title: 'Add a Clear completed button',
      summary: 'Clear completed todos.',
      approach: 'A button.',
      steps: ['Add it.'],
      files: ['feature.txt'],
      acceptanceCriteria: ['It clears.'],
      verification: ['A test.'],
      risks: [],
    };
    const runConfig: FactoryConfig = { ...config, sandbox: { ...config.sandbox, setup: [] } };
    const labels: string[] = [];
    const github = new Proxy({} as Record<string, unknown>, {
      get(_target, name) {
        if (name === 'repo') return 'owner/repo';
        if (name === 'token') return token;
        if (name === 'then') return undefined;
        return async (...args: unknown[]) => {
          if (name === 'addLabels') labels.push(...(args[1] as string[]));
          if (name === 'listIssueComments') return [];
          if (name === 'comment') return { id: 1 };
          return undefined;
        };
      },
    }) as unknown as GitHub;
    const workspaces: Workspace[] = [];
    const createWorkspace = async () => {
      const workspace = new Workspace(await LocalSandbox.create(), runConfig, 'owner/repo', token, {
        remoteUrl: remote,
      });
      workspaces.push(workspace);
      return workspace;
    };
    const factory = (agent: typeof runAgent) =>
      new Factory(
        runConfig,
        github,
        issue,
        new RunTrace(
          {
            id: `4-checkpoint-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            repo: 'owner/repo',
            issue: { number: 4, title: issue.title, url: issue.html_url },
          },
          new Telemetry(),
        ),
        { runAgent: agent, createWorkspace },
      );
    const planner = { sessionId: 's', output: plan, session: { close() {} } };
    try {
      const first = factory((async (options) => {
        if (options.agent.name === 'planner') return planner;
        await options.workspace.execOrThrow('echo half-done > feature.txt');
        throw new AgentError('session/prompt: Internal error ({"codexErrorInfo":"usageLimitExceeded"})', 's');
      }) as typeof runAgent);
      await first.attempt(() => first.run());
      await first.cleanup();

      expect(labels).toContain('factory:blocked');
      expect(git(remote, 'show', `${branch}:feature.txt`)).toBe('half-done');

      let task = '';
      let found = '';
      const second = factory((async (options) => {
        if (options.agent.name === 'planner') return planner;
        task = options.task;
        found = (await options.workspace.execOrThrow('cat feature.txt')).trim();
        throw new AgentError('stop here', 's');
      }) as typeof runAgent);
      await second.attempt(() => second.run());
      await second.cleanup();

      expect(found).toBe('half-done');
      expect(task).toContain('An earlier run stopped');
    } finally {
      await Promise.all(workspaces.map((workspace) => workspace.kill()));
      rmSync(host, { recursive: true, force: true });
    }
  });
});

test.describe('checkpoints and open pull requests', { tags: ['factory'] }, () => {
  test('never pushes a checkpoint over the head of an open pull request', async () => {
    const { host, remote, seed } = seededRemote();
    const branch = 'factory/6-x';
    git(seed, 'checkout', '-b', branch);
    writeFileSync(join(seed, 'README.md'), 'published\n');
    git(seed, 'commit', '-qam', 'Published work');
    git(seed, 'push', remote, branch);
    const head = git(remote, 'rev-parse', branch);
    const issue = { number: 6, title: 'x', body: '', state: 'open', html_url: '', labels: [] } as unknown as Issue;
    const plan = {
      actionable: true,
      title: 'x',
      summary: 'x',
      approach: 'x',
      steps: [],
      files: [],
      acceptanceCriteria: [],
      verification: [],
      risks: [],
    } as unknown as Plan;
    const github = new Proxy({} as Record<string, unknown>, {
      get(_target, name) {
        if (name === 'repo') return 'owner/repo';
        if (name === 'token') return token;
        if (name === 'then') return undefined;
        return async () => {
          if (name === 'listIssueComments') return [];
          if (name === 'comment') return { id: 1 };
          if (name === 'findOpenPullRequest') return { number: 12 };
          return undefined;
        };
      },
    }) as unknown as GitHub;
    const runConfig: FactoryConfig = { ...config, sandbox: { ...config.sandbox, setup: [] } };
    const factory = new Factory(
      runConfig,
      github,
      issue,
      new RunTrace(
        { id: `6-pr-${Date.now()}`, repo: 'owner/repo', issue: { number: 6, title: 'x', url: '' } },
        new Telemetry(),
      ),
      {
        createWorkspace: async () =>
          new Workspace(await LocalSandbox.create(), runConfig, 'owner/repo', token, { remoteUrl: remote }),
        runAgent: (async (options: Parameters<typeof runAgent>[0]) => {
          if (options.agent.name === 'planner') return { sessionId: 's', output: plan, session: { close() {} } };
          await options.workspace.execOrThrow('echo unfinished > feature.txt');
          throw new AgentError('usage limit', 's');
        }) as typeof runAgent,
      },
    );
    try {
      await factory.attempt(() => factory.run());

      expect(git(remote, 'rev-parse', branch)).toBe(head);
    } finally {
      await factory.cleanup();
      rmSync(host, { recursive: true, force: true });
    }
  });
});

test.describe('run cleanup', { tags: ['factory'] }, () => {
  test('removes the implementer’s sandbox even when it is created after the run stopped', async () => {
    const issue = { number: 5, title: 'x', body: '', state: 'open', html_url: '', labels: [] } as unknown as Issue;
    const github = new Proxy({} as Record<string, unknown>, {
      get(_target, name) {
        if (name === 'repo') return 'owner/repo';
        if (name === 'token') return token;
        if (name === 'then') return undefined;
        if (name === 'listIssueComments') return async () => Promise.reject(new Error('GitHub is down'));
        return async () => (name === 'comment' ? { id: 1 } : undefined);
      },
    }) as unknown as GitHub;
    const sandboxes: LocalSandbox[] = [];
    let created!: () => void;
    const late = new Promise<void>((resolve) => (created = resolve));
    const factory = new Factory(
      { ...config, sandbox: { ...config.sandbox, setup: [] } },
      github,
      issue,
      new RunTrace(
        { id: `5-cleanup-${Date.now()}`, repo: 'owner/repo', issue: { number: 5, title: 'x', url: '' } },
        new Telemetry(),
      ),
      {
        createWorkspace: async (purpose) => {
          // The implementer's sandbox takes longer to start than the run takes to fail.
          if (purpose === 'workspace') await new Promise((resolve) => setTimeout(resolve, 300));
          const sandbox = await LocalSandbox.create();
          sandboxes.push(sandbox);
          if (purpose === 'workspace') created();
          return new Workspace(sandbox, config, 'owner/repo', token, { remoteUrl: '/nonexistent' });
        },
      },
    );

    await factory.attempt(() => factory.run());
    await factory.cleanup();
    await late;

    expect(sandboxes).toHaveLength(1);
    expect(await waitFor(() => sandboxes.every((sandbox) => !existsSync(sandbox.root)))).toBe(true);
  });
});

test.describe('evidence files', { tags: ['factory'] }, () => {
  test('accepts real files under evidence/ and refuses links that lead out of it', async () => {
    const workspace = new Workspace(await LocalSandbox.create(), config, 'owner/repo', token);
    try {
      await workspace.execOrThrow(
        [
          `mkdir -p ${workspace.repoDir}/evidence/sub ${workspace.repoDir}/../secrets`,
          `cd ${workspace.repoDir}`,
          'echo token > ../secrets/auth.json',
          'echo png > evidence/shot.png',
          ': > evidence/empty.png',
          'ln -s ../../secrets/auth.json evidence/link.png',
          'ln -s ../../secrets evidence/dir',
        ].join(' && '),
        { cwd: '/' },
      );

      expect(await workspace.isEvidenceFile('evidence/shot.png')).toBe(true);
      for (const path of [
        'evidence/empty.png',
        'evidence/link.png',
        'evidence/dir/auth.json',
        'evidence/missing.png',
      ]) {
        expect(await workspace.isEvidenceFile(path), path).toBe(false);
      }

      await workspace.execOrThrow(`cd ${workspace.repoDir} && rm -rf evidence && ln -s ../secrets evidence`, {
        cwd: '/',
      });
      expect(await workspace.isEvidenceFile('evidence/auth.json')).toBe(false);
    } finally {
      await workspace.kill();
    }
  });
});
