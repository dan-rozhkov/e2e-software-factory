import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import type { ExecResult, SandboxProcess } from './types.ts';

/** Wraps a child process as a SandboxProcess. */
export function wrapChild(child: ChildProcessByStdio<Writable, Readable, Readable>): SandboxProcess {
  child.stdin.on('error', () => undefined);
  const exited = new Promise<number>((resolve) => {
    child.on('error', () => resolve(1));
    child.on('close', (code) => resolve(code ?? 1));
  });
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: child.stderr,
    exited,
    kill: () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    },
  };
}

/** Runs a program to completion, feeding `input` on stdin, and collects its output. */
export function run(
  executable: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    input?: Uint8Array;
    timeoutMs?: number;
    /** Starts the program as the leader of a new process group, reported to `onSpawn`. */
    detached?: boolean;
    onSpawn?: (pid: number) => void;
  } = {},
): Promise<ExecResult & { bytes: Buffer }> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: options.detached ?? false,
    });
    if (child.pid !== undefined) options.onSpawn?.(child.pid);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
    child.stdin.on('error', () => undefined);
    let timedOut = false;
    const timer =
      options.timeoutMs && options.timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill('SIGKILL');
          }, options.timeoutMs)
        : undefined;
    child.on('error', (error) => {
      if (timer) clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      const bytes = Buffer.concat(out);
      const stderr = Buffer.concat(err).toString('utf8') + (timedOut ? `\nTimed out after ${options.timeoutMs}ms` : '');
      resolve({ exitCode: code ?? 1, stdout: bytes.toString('utf8'), stderr, bytes });
    });
    child.stdin.end(options.input ?? undefined);
  });
}
