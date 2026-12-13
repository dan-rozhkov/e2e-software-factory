import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FactoryConfig } from './config.ts';
import { createSandbox, repoDirOf, type ExecResult, type Sandbox, type SandboxProcess } from './sandbox/index.ts';
import { run } from './sandbox/process.ts';

export type { ExecResult } from './sandbox/index.ts';

/** Marks a checkpoint commit: unfinished work the factory pushed so a stopped run loses little. */
export const CHECKPOINT_TRAILER = 'Factory-Checkpoint: true';
const CHECKPOINT_MESSAGE = `Unfinished work (factory checkpoint)\n\nThe factory pushed this so a stopped run can continue.\n\n${CHECKPOINT_TRAILER}`;

export function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'"'"'`)}'`;
}

export function tail(text: string, lines = 80): string {
  return text.trimEnd().split('\n').slice(-lines).join('\n');
}

/** Runs git on the host, where the GitHub token lives. */
export type HostGit = (args: string[]) => Promise<ExecResult>;

/** Runs host git with the token in its environment, as an http header for GitHub only. */
function hostGitWithToken(githubToken: string): HostGit {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  if (githubToken) {
    const basic = Buffer.from(`x-access-token:${githubToken}`).toString('base64');
    Object.assign(env, {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
    });
  }
  return (args) => run('git', args, { env, timeoutMs: 10 * 60 * 1000 });
}

/**
 * One sandbox holding a clone of the repository. Git that talks to GitHub runs on the host, in a
 * mirror of the repository: the sandbox gets and gives commits as bundles and never sees the
 * token, and no hook or profile in the sandbox runs next to it.
 */
export class Workspace {
  readonly sandbox: Sandbox;
  readonly repoDir: string;
  readonly appPort: number;
  readonly appUrl: string;
  private readonly githubToken: string;
  private readonly repo: string;
  private readonly remoteUrl: string;
  private readonly hostGit: HostGit;
  private mirror: string | undefined;

  constructor(
    sandbox: Sandbox,
    config: FactoryConfig,
    repo: string,
    githubToken: string,
    options: { remoteUrl?: string; hostGit?: HostGit } = {},
  ) {
    this.sandbox = sandbox;
    this.repoDir = repoDirOf(sandbox, config);
    this.repo = repo;
    this.githubToken = githubToken;
    this.remoteUrl = options.remoteUrl ?? `https://github.com/${repo}.git`;
    this.hostGit = options.hostGit ?? hostGitWithToken(githubToken);
    // The test browser runs next to the app, in the same sandbox.
    this.appPort = sandbox.appPort ?? config.testing.appPort;
    this.appUrl = `http://127.0.0.1:${this.appPort}`;
  }

  static async create(options: {
    config: FactoryConfig;
    repo: string;
    githubToken: string;
    metadata: Record<string, string>;
  }): Promise<Workspace> {
    const sandbox = await createSandbox(options.config, options.metadata);
    return new Workspace(sandbox, options.config, options.repo, options.githubToken);
  }

  get id(): string {
    return this.sandbox.id;
  }

  /** Runs a shell command in the sandbox and returns its output without throwing on a non-zero exit. */
  async exec(
    command: string,
    options: { cwd?: string; envs?: Record<string, string>; timeoutMs?: number } = {},
  ): Promise<ExecResult> {
    return this.sandbox.exec(command, {
      cwd: options.cwd ?? this.repoDir,
      env: options.envs,
      timeoutMs: options.timeoutMs,
    });
  }

  async execOrThrow(command: string, options: { cwd?: string; envs?: Record<string, string> } = {}): Promise<string> {
    const result = await this.exec(command, options);
    if (result.exitCode !== 0) {
      const output = tail(result.stderr || result.stdout);
      throw new Error(`\`${this.redact(command)}\` exited with ${result.exitCode}\n${this.redact(output)}`);
    }
    return result.stdout;
  }

  private redact(text: string): string {
    if (!this.githubToken) return text;
    const basic = Buffer.from(`x-access-token:${this.githubToken}`).toString('base64');
    return text.replaceAll(basic, '***').replaceAll(this.githubToken, '***');
  }

  /** Runs host git; `shown` is how the command reads in an error. */
  private async git(args: string[], shown: string): Promise<void> {
    const result = await this.hostGit(args);
    if (result.exitCode !== 0) {
      throw new Error(
        `\`${shown}\` exited with ${result.exitCode}\n${this.redact(tail(result.stderr || result.stdout))}`,
      );
    }
  }

  /** The host mirror of the repository, made on first use. */
  private async mirrorDir(): Promise<string> {
    if (!this.mirror) {
      this.mirror = mkdtempSync(join(tmpdir(), 'factory-git-'));
      await this.git(['init', '-q', '--bare', this.mirror], 'git init --bare');
    }
    return this.mirror;
  }

  /** Fetches branches from GitHub into the host mirror. */
  private async fetchIntoMirror(refspec: string, shown: string): Promise<string> {
    const mirror = await this.mirrorDir();
    await this.git(['-C', mirror, 'fetch', '-q', '--prune', this.remoteUrl, refspec], shown);
    return mirror;
  }

  /** Sends refs of the host mirror into the sandbox as a bundle, at a path next to the repository. */
  private async sendBundle(mirror: string, refs: string[]): Promise<string> {
    const local = join(mirror, 'out.bundle');
    await this.git(['-C', mirror, 'bundle', 'create', '-q', local, ...refs], 'git bundle create');
    const remote = `${this.repoDir}.in.bundle`;
    await this.sandbox.writeFile(remote, new Uint8Array(readFileSync(local)));
    rmSync(local, { force: true });
    return remote;
  }

  /** Clones `branch` (with every other branch as `origin/*`) into the sandbox; origin points at GitHub, without a token. */
  async clone(branch: string): Promise<void> {
    const mirror = await this.fetchIntoMirror('+refs/heads/*:refs/heads/*', `git clone ${this.repo}`);
    const bundle = await this.sendBundle(mirror, ['--all']);
    const parent = this.repoDir.slice(0, this.repoDir.lastIndexOf('/')) || '/';
    await this.execOrThrow(
      [
        `git clone -q --branch ${shellQuote(branch)} ${shellQuote(bundle)} ${shellQuote(this.repoDir)}`,
        `git -C ${shellQuote(this.repoDir)} remote set-url origin ${shellQuote(`https://github.com/${this.repo}.git`)}`,
        `rm -f ${shellQuote(bundle)}`,
      ].join(' && '),
      { cwd: parent },
    );
  }

  /** Updates `origin/<branch>` in the sandbox from GitHub. */
  async fetch(branch: string): Promise<void> {
    const ref = `refs/heads/${branch}`;
    const mirror = await this.fetchIntoMirror(`+${ref}:${ref}`, `git fetch origin ${branch}`);
    const bundle = await this.sendBundle(mirror, [ref]);
    await this.execOrThrow(
      `git fetch -q ${shellQuote(bundle)} ${shellQuote(`+${ref}:refs/remotes/origin/${branch}`)} && rm -f ${shellQuote(bundle)}`,
    );
  }

  /**
   * Force-pushes the working tree, committed or not, to `branch` as one checkpoint commit on top of
   * HEAD. It goes through a temporary index, so the agent's index, HEAD, and files stay as they
   * are. Returns false when nothing changed since the last checkpoint.
   */
  async checkpoint(branch: string): Promise<boolean> {
    const script = [
      'set -e',
      'index=$(mktemp)',
      'trap \'rm -f "$index"\' EXIT',
      'cp "$(git rev-parse --git-path index)" "$index" 2>/dev/null || true',
      'GIT_INDEX_FILE="$index" git add -A',
      'tree=$(GIT_INDEX_FILE="$index" git write-tree)',
      'last=$(git rev-parse -q --verify "refs/factory/checkpoint^{tree}" 2>/dev/null || true)',
      'if [ -z "$last" ] && [ "$tree" = "$(git rev-parse "HEAD^{tree}")" ]; then exit 0; fi',
      'if [ "$tree" = "$last" ] && [ "$(git rev-parse refs/factory/checkpoint~1)" = "$(git rev-parse HEAD)" ]; then exit 0; fi',
      'export GIT_AUTHOR_NAME="$(git config user.name || echo \'e2e software factory\')"',
      'export GIT_AUTHOR_EMAIL="$(git config user.email || echo factory@localhost)"',
      'export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"',
      `commit=$(git commit-tree "$tree" -p HEAD -m ${shellQuote(CHECKPOINT_MESSAGE)})`,
      'git update-ref refs/factory/checkpoint "$commit"',
      'echo "$commit"',
    ].join('\n');
    const commit = (await this.execOrThrow(script)).trim();
    if (!commit) return false;
    await this.push(branch, { force: true, ref: 'refs/factory/checkpoint' });
    return true;
  }

  /**
   * When `origin/<branch>` ends in a checkpoint, puts its work back into the working tree, uncommitted,
   * on top of the commit it was taken from. Returns whether it did.
   */
  async restoreCheckpoint(branch: string): Promise<boolean> {
    const ref = shellQuote(`refs/remotes/origin/${branch}`);
    const message = await this.exec(`git log -1 --format=%B ${ref}`);
    if (message.exitCode !== 0 || !message.stdout.includes(CHECKPOINT_TRAILER)) return false;
    await this.execOrThrow(`git reset -q --hard ${ref} && git reset -q HEAD~1`);
    return true;
  }

  /**
   * Whether `path` is a non-empty regular file inside the repository's `evidence/` directory:
   * not a link, and not reached through a linked directory, so evidence cannot point at a
   * sign-in file or anything else outside it.
   */
  async isEvidenceFile(path: string): Promise<boolean> {
    const script = [
      `p=${shellQuote(path)}`,
      '[ -f "$p" ] && [ ! -L "$p" ] && [ -s "$p" ] || exit 1',
      'dir=$(cd "$(dirname -- "$p")" && pwd -P) || exit 1',
      'root=$(pwd -P)',
      'case "$dir/" in "$root/evidence/"*) exit 0 ;; *) exit 1 ;; esac',
    ].join('\n');
    return (await this.exec(script)).exitCode === 0;
  }

  /** Pushes the sandbox's HEAD, or another of its refs, to `branch` on GitHub. */
  async push(branch: string, options: { force?: boolean; ref?: string } = {}): Promise<void> {
    const ref = options.ref ?? 'HEAD';
    const bundle = `${this.repoDir}.out.bundle`;
    await this.execOrThrow(`git bundle create -q ${shellQuote(bundle)} ${shellQuote(ref)}`);
    const mirror = await this.mirrorDir();
    const local = join(mirror, 'in.bundle');
    writeFileSync(local, await this.sandbox.readFile(bundle));
    await this.git(['-C', mirror, 'fetch', '-q', local, `+${ref}:refs/factory/push`], 'git bundle unbundle');
    rmSync(local, { force: true });
    const force = options.force ? ['--force'] : [];
    await this.git(
      ['-C', mirror, 'push', '-q', ...force, this.remoteUrl, `refs/factory/push:refs/heads/${branch}`],
      `git push ${force.join(' ')}${force.length ? ' ' : ''}origin HEAD:refs/heads/${branch}`,
    );
  }

  /** Copies paths (relative to the repository) out of the sandbox into a local directory. */
  async download(paths: string[], localDir: string): Promise<boolean> {
    const existing: string[] = [];
    for (const path of paths) {
      if ((await this.exec(`test -e ${shellQuote(path)}`)).exitCode === 0) existing.push(path);
    }
    if (existing.length === 0) return false;
    const archive = `/tmp/factory-download-${Date.now()}.tgz`;
    await this.execOrThrow(`tar czf ${archive} ${existing.map(shellQuote).join(' ')}`);
    const bytes = await this.sandbox.readFile(archive);
    await this.exec(`rm -f ${archive}`);
    mkdirSync(localDir, { recursive: true });
    const localArchive = join(localDir, '.download.tgz');
    writeFileSync(localArchive, bytes);
    execFileSync('tar', ['xzf', localArchive, '-C', localDir]);
    execFileSync('rm', [localArchive]);
    return true;
  }

  /** Reads a file; a relative path is relative to the repository. */
  async readFile(path: string): Promise<Uint8Array> {
    return this.sandbox.readFile(path.startsWith('/') ? path : `${this.repoDir}/${path}`);
  }

  /** Writes a file; a path starting with `~/` is relative to the sandbox user's home. */
  async writeFile(path: string, content: Uint8Array): Promise<void> {
    const target = path.startsWith('~/') ? `${this.sandbox.home}/${path.slice(2)}` : path;
    await this.sandbox.writeFile(target.startsWith('/') ? target : `${this.repoDir}/${target}`, content);
  }

  spawn(argv: string[], options: { cwd?: string; env: Record<string, string> }): SandboxProcess {
    return this.sandbox.spawn(argv, { cwd: options.cwd ?? this.repoDir, env: options.env });
  }

  async kill(): Promise<void> {
    if (this.mirror) rmSync(this.mirror, { recursive: true, force: true });
    await this.sandbox.kill();
  }
}
