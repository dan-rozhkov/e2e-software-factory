import { spawn } from 'node:child_process';
import { hostname } from 'node:os';
import type { FactoryConfig } from '../config.ts';
import { run, wrapChild } from './process.ts';
import type { ExecOptions, ExecResult, Sandbox, SandboxProcess } from './types.ts';

/** The label every factory container carries, so `pnpm factory cleanup` can find leftovers. */
export const CONTAINER_LABEL = 'e2e-factory';
/** Which factory process owns a container: `<host>:<pid>`. */
export const OWNER_LABEL = `${CONTAINER_LABEL}.owner`;

/**
 * The containers `pnpm factory cleanup` may remove, from `docker ps` rows of `<id>\t<owner>`:
 * those whose owning process on this machine has ended, and those with no owner. Containers of a
 * run still going, or of another machine sharing the daemon, stay.
 */
export function staleContainers(rows: string, host: string, isAlive: (pid: number) => boolean): string[] {
  return rows
    .split('\n')
    .filter(Boolean)
    .flatMap((row) => {
      const [id = '', owner = ''] = row.split('\t');
      if (!owner) return [id];
      const at = owner.lastIndexOf(':');
      if (owner.slice(0, at) !== host) return [];
      return isAlive(Number(owner.slice(at + 1))) ? [] : [id];
    });
}

/**
 * A Docker container started from the factory image. Commands run through `docker exec`.
 * Environment values travel in the docker CLI's own environment and are named with `-e NAME`,
 * so they never appear in a process list on the host.
 */
export class DockerSandbox implements Sandbox {
  readonly id: string;
  readonly home: string;
  readonly toolsDir = '/opt/factory';

  private constructor(id: string, home: string) {
    this.id = id;
    this.home = home;
  }

  static async create(config: FactoryConfig, labels: Record<string, string>): Promise<DockerSandbox> {
    const { image, cpus, memory } = config.sandbox;
    const args = ['run', '-d', '--rm', '--init', '--label', CONTAINER_LABEL];
    args.push('--label', `${OWNER_LABEL}=${hostname()}:${process.pid}`);
    for (const [key, value] of Object.entries(labels)) args.push('--label', `${CONTAINER_LABEL}.${key}=${value}`);
    if (cpus) args.push('--cpus', String(cpus));
    if (memory) args.push('--memory', memory);
    // Chromium needs more shared memory than Docker's 64 MB default.
    args.push('--shm-size', '1g', image, 'sleep', 'infinity');
    const started = await run('docker', args);
    if (started.exitCode !== 0) {
      throw new Error(`docker run ${image} failed: ${started.stderr.trim()}${hint(started.stderr)}`);
    }
    const id = started.stdout.trim().slice(0, 12);
    const home = (await run('docker', ['exec', id, 'sh', '-c', 'printf %s "$HOME"'])).stdout.trim() || '/root';
    return new DockerSandbox(id, home);
  }

  private execArgs(options: { cwd?: string; env?: Record<string, string> }, interactive: boolean): string[] {
    const args = ['exec'];
    if (interactive) args.push('-i');
    if (options.cwd) args.push('-w', options.cwd);
    for (const name of Object.keys(options.env ?? {})) args.push('-e', name);
    args.push(this.id);
    return args;
  }

  async exec(command: string, options: ExecOptions = {}): Promise<ExecResult> {
    const { exitCode, stdout, stderr } = await run(
      'docker',
      [...this.execArgs(options, false), 'bash', '-lc', command],
      { env: { ...process.env, ...options.env }, timeoutMs: options.timeoutMs ?? 10 * 60 * 1000 },
    );
    return { exitCode, stdout, stderr };
  }

  /**
   * Starts the process as the leader of its own process group in the container. Killing the
   * `docker exec` client does not reach the container, so `kill()` stops the whole group there:
   * the agent and every MCP server, dev server, or browser it started.
   */
  spawn(argv: string[], options: { cwd: string; env: Record<string, string> }): SandboxProcess {
    const pidFile = `/tmp/factory-agent-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.pid`;
    const child = spawn(
      'docker',
      [...this.execArgs(options, true), 'setsid', '-w', 'sh', '-c', 'echo $$ > "$0"; exec "$@"', pidFile, ...argv],
      { env: { ...process.env, ...options.env }, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const wrapped = wrapChild(child);
    return {
      ...wrapped,
      kill: () => {
        wrapped.kill();
        run('docker', [
          'exec',
          this.id,
          'sh',
          '-c',
          'kill -s KILL -- -"$(cat "$0")" 2>/dev/null; rm -f "$0"',
          pidFile,
        ]).catch(() => undefined);
      },
    };
  }

  async readFile(path: string): Promise<Uint8Array> {
    const result = await run('docker', ['exec', this.id, 'cat', path]);
    if (result.exitCode !== 0) throw new Error(`Cannot read ${path}: ${result.stderr.trim()}`);
    return new Uint8Array(result.bytes);
  }

  async writeFile(path: string, content: Uint8Array): Promise<void> {
    const result = await run(
      'docker',
      ['exec', '-i', this.id, 'sh', '-c', 'mkdir -p "$(dirname "$1")" && cat > "$1"', 'sh', path],
      { input: content },
    );
    if (result.exitCode !== 0) throw new Error(`Cannot write ${path}: ${result.stderr.trim()}`);
  }

  async kill(): Promise<void> {
    await run('docker', ['rm', '-f', this.id]).catch(() => undefined);
  }
}

function hint(stderr: string): string {
  if (/Unable to find image|pull access denied|No such image/i.test(stderr))
    return '\nBuild it with `pnpm factory template`.';
  if (/Cannot connect to the Docker daemon/i.test(stderr)) return '\nStart Docker and try again.';
  return '';
}
