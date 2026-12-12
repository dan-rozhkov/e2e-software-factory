import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from 'e2e';
import type { FactoryConfig } from '../factory/src/config.ts';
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
