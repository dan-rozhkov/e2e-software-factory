import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    /** Where the app under test runs. */
    appUrl: string;
  }
}

export const RESULTS_DIR = '.browser-agent/results';

const port = Number(process.env.APP_PORT ?? 5173);
// 127.0.0.1, not localhost: in the sandbox image Node resolves localhost to ::1 first.
const localUrl = `http://127.0.0.1:${port}`;

async function answers(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

async function waitUntilReady(url: string, server: ChildProcess, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (server.exitCode !== null)
      throw new Error(`the dev server exited with code ${server.exitCode}: see ${RESULTS_DIR}/app.log`);
    if (await answers(url)) return;
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`the dev server did not answer at ${url} in ${timeoutMs / 1000} s: see ${RESULTS_DIR}/app.log`);
}

/**
 * Vitest global setup: starts the dev server the way e2e.config.ts does, or reuses one that
 * already answers, and gives the tests its URL through `inject('appUrl')`.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const appUrl = process.env.APP_URL ?? localUrl;
  project.provide('appUrl', appUrl);
  if ((await answers(appUrl)) || (await answers(localUrl))) return async () => {};

  mkdirSync(RESULTS_DIR, { recursive: true });
  const log = createWriteStream(`${RESULTS_DIR}/app.log`);
  const server = spawn('pnpm', ['dev', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    // Its own process group, so the teardown stops vite along with pnpm.
    detached: true,
  });
  server.stdout?.pipe(log);
  server.stderr?.pipe(log);
  try {
    await waitUntilReady(localUrl, server);
  } catch (error) {
    // A server that never answered would outlive the run.
    if (server.exitCode === null && server.pid !== undefined) process.kill(-server.pid, 'SIGTERM');
    throw error;
  }

  return async () => {
    if (server.exitCode === null && server.pid !== undefined) {
      const exited = new Promise((done) => server.once('exit', done));
      process.kill(-server.pid, 'SIGTERM');
      await Promise.race([exited, new Promise((done) => setTimeout(done, 5000))]);
    }
    log.end();
  };
}
