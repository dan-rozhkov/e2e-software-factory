import type { Readable, Writable } from 'node:stream';

export type ExecResult = { exitCode: number; stdout: string; stderr: string };

export type ExecOptions = { cwd?: string; env?: Record<string, string>; timeoutMs?: number };

/** A process started in a sandbox, with its stdio streams. */
export type SandboxProcess = {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  /** Resolves with the exit code once the process ends; a signal counts as 1. */
  readonly exited: Promise<number>;
  kill(): void;
};

/**
 * Where an agent works: a clone of the repository, its tools, and the app it tests. A driver
 * provides it (`docker` or `local`); everything above this interface is driver-neutral.
 */
export interface Sandbox {
  readonly id: string;
  /** The home directory of the user commands run as. */
  readonly home: string;
  /**
   * Where relative paths and the repository go: the sandbox's own directory. Defaults to `home`,
   * right for a container; a local sandbox sets it, since its home is yours.
   */
  readonly workdir?: string;
  /**
   * Directory holding the factory's own sandbox tools (result-mcp.ts). It comes from the image or
   * the factory checkout, never from the repository under work, so a pull request cannot change it.
   */
  readonly toolsDir: string;
  /** The port the app's dev server takes in this sandbox; `testing.appPort` when the driver does not pick one. */
  readonly appPort?: number;
  /** Runs a shell command and returns its output; a non-zero exit is not an error. */
  exec(command: string, options?: ExecOptions): Promise<ExecResult>;
  /** Starts a long-running process (an ACP agent) with piped stdio. */
  spawn(argv: string[], options: { cwd: string; env: Record<string, string> }): SandboxProcess;
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, content: Uint8Array): Promise<void>;
  kill(): Promise<void>;
}
