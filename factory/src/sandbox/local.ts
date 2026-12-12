import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { ROOT } from '../config.ts';
import { run, wrapChild } from './process.ts';
import type { ExecOptions, ExecResult, Sandbox, SandboxProcess } from './types.ts';

// The only host variables a command inherits. Everything else, credentials included, must be passed explicitly.
const BASE_ENV = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'PNPM_HOME'];

/**
 * A temporary directory on this machine. No isolation: agents run with your user's rights and
 * see your files. Use it to debug the factory, or where Docker is not available.
 */
export class LocalSandbox implements Sandbox {
  readonly id: string;
  readonly home = homedir();
  readonly root: string;
  readonly toolsDir = resolve(ROOT, 'factory/src/acp');

  private constructor(root: string) {
    this.root = root;
    this.id = `local-${root.split('-').at(-1)}`;
  }

  static async create(): Promise<LocalSandbox> {
    return new LocalSandbox(mkdtempSync(join(tmpdir(), 'factory-')));
  }

  private env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const name of BASE_ENV) if (process.env[name] !== undefined) env[name] = process.env[name];
    return { ...env, ...extra };
  }

  private resolve(path: string): string {
    return path.startsWith('/') || path.startsWith('~') ? path.replace(/^~/, this.home) : join(this.root, path);
  }

  async exec(command: string, options: ExecOptions = {}): Promise<ExecResult> {
    const { exitCode, stdout, stderr } = await run('bash', ['-c', command], {
      cwd: options.cwd ?? this.root,
      env: this.env(options.env),
      timeoutMs: options.timeoutMs ?? 10 * 60 * 1000,
    });
    return { exitCode, stdout, stderr };
  }

  spawn(argv: string[], options: { cwd: string; env: Record<string, string> }): SandboxProcess {
    const [executable, ...args] = argv;
    if (!executable) throw new Error('Nothing to spawn');
    const child = spawn(executable, args, {
      cwd: options.cwd,
      env: this.env(options.env),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return wrapChild(child);
  }

  async readFile(path: string): Promise<Uint8Array> {
    return new Uint8Array(readFileSync(this.resolve(path)));
  }

  async writeFile(path: string, content: Uint8Array): Promise<void> {
    const target = this.resolve(path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }

  async kill(): Promise<void> {
    rmSync(this.root, { recursive: true, force: true });
  }
}
