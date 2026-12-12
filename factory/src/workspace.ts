import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FactoryConfig } from './config.ts';
import { createSandbox, repoDirOf, type ExecResult, type Sandbox, type SandboxProcess } from './sandbox/index.ts';

export type { ExecResult } from './sandbox/index.ts';

export function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'"'"'`)}'`;
}

export function tail(text: string, lines = 80): string {
  return text.trimEnd().split('\n').slice(-lines).join('\n');
}

/** One sandbox holding a clone of the repository. */
export class Workspace {
  readonly sandbox: Sandbox;
  readonly repoDir: string;
  readonly appUrl: string;
  private readonly githubToken: string;
  private readonly repo: string;

  constructor(sandbox: Sandbox, config: FactoryConfig, repo: string, githubToken: string) {
    this.sandbox = sandbox;
    this.repoDir = repoDirOf(sandbox, config);
    this.repo = repo;
    this.githubToken = githubToken;
    // The e2e browser runs next to the app, in the same sandbox.
    this.appUrl = `http://localhost:${config.e2e.appPort}`;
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

  private get gitAuth(): string {
    const basic = Buffer.from(`x-access-token:${this.githubToken}`).toString('base64');
    return `-c http.https://github.com/.extraheader=${shellQuote(`AUTHORIZATION: basic ${basic}`)}`;
  }

  private redact(text: string): string {
    if (!this.githubToken) return text;
    const basic = Buffer.from(`x-access-token:${this.githubToken}`).toString('base64');
    return text.replaceAll(basic, '***').replaceAll(this.githubToken, '***');
  }

  /**
   * Runs a git command that talks to GitHub. The token goes into this one command only,
   * so the agents, which share the sandbox, never see it in their environment or git config.
   */
  async gitRemote(args: string): Promise<string> {
    return this.execOrThrow(`git ${this.gitAuth} ${args}`);
  }

  async clone(branch: string): Promise<void> {
    const parent = this.repoDir.slice(0, this.repoDir.lastIndexOf('/')) || '/';
    await this.execOrThrow(
      `git ${this.gitAuth} clone --branch ${shellQuote(branch)} https://github.com/${this.repo}.git ${shellQuote(this.repoDir)}`,
      { cwd: parent },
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
    await this.sandbox.kill();
  }
}
