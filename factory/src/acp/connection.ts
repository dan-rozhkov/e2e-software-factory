import { createInterface } from 'node:readline';
import type { SandboxProcess } from '../sandbox/index.ts';

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; method: string };

/** A JSON-RPC error an ACP agent answered with. */
export class RpcError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(method: string, error: { code: number; message: string; data?: unknown }) {
    const detail = typeof error.data === 'string' ? error.data : error.data ? JSON.stringify(error.data) : '';
    super(`${method}: ${error.message}${detail ? ` (${detail.slice(0, 500)})` : ''}`);
    this.code = error.code;
    this.data = error.data;
  }
}

export type IncomingHandlers = {
  /** Answers a request from the agent; throwing answers with an error. */
  request(method: string, params: unknown): Promise<unknown>;
  notification(method: string, params: unknown): void;
};

/**
 * The client side of an ACP connection: newline-delimited JSON-RPC 2.0 over the agent's stdio.
 * Every pending request fails when the agent exits.
 */
export class AcpConnection {
  private readonly process: SandboxProcess;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private closedError: Error | undefined;
  stderr = '';

  constructor(process: SandboxProcess, handlers: IncomingHandlers) {
    this.process = process;
    process.stderr.setEncoding('utf8');
    process.stderr.on('data', (data: string) => {
      this.stderr = (this.stderr + data).slice(-20_000);
    });
    createInterface({ input: process.stdout }).on('line', (line) => this.receive(line, handlers));
    void process.exited.then((code) => {
      const last = this.stderr.trim().split('\n').slice(-5).join('\n');
      return this.fail(new Error(`The agent exited with code ${code}${last ? `:\n${last}` : ''}`));
    });
  }

  private receive(line: string, handlers: IncomingHandlers): void {
    if (!line.trim()) return;
    let message: {
      id?: number | string;
      method?: string;
      params?: unknown;
      result?: unknown;
      error?: { code: number; message: string; data?: unknown };
    };
    try {
      message = JSON.parse(line) as typeof message;
    } catch {
      // Not protocol traffic: an agent that prints to stdout. Keep it with stderr for errors.
      this.stderr = (this.stderr + line + '\n').slice(-20_000);
      return;
    }
    if (message.method && message.id !== undefined) {
      const id = message.id;
      handlers.request(message.method, message.params).then(
        (result) => this.write({ jsonrpc: '2.0', id, result: result ?? null }),
        (error: Error) => this.write({ jsonrpc: '2.0', id, error: { code: -32603, message: error.message } }),
      );
    } else if (message.method) {
      handlers.notification(message.method, message.params);
    } else if (typeof message.id === 'number') {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new RpcError(pending.method, message.error));
      else pending.resolve(message.result);
    }
  }

  private write(message: unknown): void {
    if (this.closedError) return;
    this.process.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private fail(error: Error): void {
    if (this.closedError) return;
    this.closedError = error;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  request<T>(method: string, params: unknown): Promise<T> {
    if (this.closedError) return Promise.reject(this.closedError);
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, method });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: '2.0', method, params });
  }

  get closed(): boolean {
    return this.closedError !== undefined;
  }

  close(): void {
    this.fail(new Error('The connection was closed'));
    this.process.stdin.end();
    this.process.kill();
  }
}
