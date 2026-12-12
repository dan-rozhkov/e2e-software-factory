import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { ROOT } from '../config.ts';
import { run, wrapChild } from './process.ts';
import type { ExecOptions, ExecResult, Sandbox, SandboxProcess } from './types.ts';

// The only host variables a command inherits. Everything else, credentials included, must be passed explicitly.
const BASE_ENV = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'PNPM_HOME'];

/** A port nothing on this machine listens on right now. */
function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() =>
        typeof address === 'object' && address ? resolvePort(address.port) : reject(new Error('No port')),
      );
    });
  });
}

/**
 * A temporary directory on this machine. No isolation: agents run with your user's rights and
 * see your files. Use it to debug the factory, or where Docker is not available. Each sandbox
 * gets its own app port, and removing it stops every process its commands started.
 */
export class LocalSandbox implements Sandbox {
  readonly id: string;
  readonly home = homedir();
  readonly root: string;
  readonly workdir: string;
  readonly toolsDir = resolve(ROOT, 'factory/src/acp');
  readonly appPort: number;
  /** Process groups started here: each command and each spawned agent leads one. */
  private readonly groups = new Set<number>();

  private constructor(root: string, appPort: number) {
    this.root = root;
    this.workdir = root;
    this.appPort = appPort;
    this.id = `local-${root.split('-').at(-1)}`;
  }

  static async create(): Promise<LocalSandbox> {
    return new LocalSandbox(mkdtempSync(join(tmpdir(), 'factory-')), await freePort());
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
      detached: true,
      onSpawn: (pid) => this.groups.add(pid),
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
      detached: true,
    });
    if (child.pid !== undefined) this.groups.add(child.pid);
    return wrapChild(child);
  }

  async readFile(path: string): Promise<Uint8Array> {
    return new Uint8Array(readFileSync(this.resolve(path)));
  }

  /**
   * Writes a file. Outside the sandbox directory (a harness's `~/` config, say) it only creates a
   * missing file: it never changes one of yours, and copying a file onto itself does nothing.
   */
  async writeFile(path: string, content: Uint8Array): Promise<void> {
    const target = this.resolve(path);
    const inside = !relative(this.root, target).startsWith('..');
    if (!inside && existsSync(target)) {
      if (Buffer.from(content).equals(readFileSync(target))) return;
      throw new Error(
        `Refusing to overwrite ${target}: it is outside the local sandbox. Remove it, or use the docker sandbox driver.`,
      );
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }

  async kill(): Promise<void> {
    for (const group of this.groups) {
      try {
        process.kill(-group, 'SIGKILL');
      } catch {
        // The group already ended.
      }
    }
    this.groups.clear();
    rmSync(this.root, { recursive: true, force: true });
  }
}
