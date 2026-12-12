import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { ROOT, type FactoryConfig, type Harness } from './config.ts';
import type { AgentPrompt } from './prompts.ts';

/**
 * Credentials the factory keeps on the host: GitHub tokens and GitHub Actions' own. No harness
 * config can forward them to an agent.
 */
export function neverForward(name: string): boolean {
  return /^(GITHUB|GH|FACTORY_GITHUB)_|GITHUB_TOKEN$|^ACTIONS_/.test(name);
}

/** The harness a role names in its frontmatter. */
export function resolveHarness(config: FactoryConfig, agent: Pick<AgentPrompt, 'harness' | 'name'>): Harness {
  const harness = config.harnesses[agent.harness];
  if (!harness) {
    const known = Object.keys(config.harnesses).join(', ');
    throw new Error(`${agent.name}: unknown harness "${agent.harness}" (factory.config.ts has ${known})`);
  }
  return harness;
}

/**
 * True when `name` matches an entry of a harness's `env`: an exact name, or `PREFIX_*`. Any other
 * wildcard, a bare `*` included, is refused: it would forward every credential on the host.
 */
function matches(patterns: string[], name: string): boolean {
  return patterns.some((pattern) => (pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : pattern === name));
}

function checkPatterns(patterns: string[]): void {
  for (const pattern of patterns) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*\*?$/.test(pattern)) {
      throw new Error(`Harness env pattern "${pattern}" is not a variable name or PREFIX_*`);
    }
  }
}

/** The host variables a harness forwards to its agent: listed or matched, set, and never a GitHub token. */
export function harnessEnv(
  harness: Pick<Harness, 'env'>,
  source: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const patterns = harness.env ?? [];
  checkPatterns(patterns);
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined || value === '' || neverForward(name)) continue;
    if (matches(patterns, name)) env[name] = value;
  }
  return env;
}

/**
 * The host files a harness copies into the sandbox, read now. `~` in `from` is the host home;
 * a relative `from` is relative to the repository root. A missing optional file is skipped.
 */
export function harnessFiles(harness: Pick<Harness, 'files'>): { to: string; content: Uint8Array }[] {
  const files: { to: string; content: Uint8Array }[] = [];
  for (const file of harness.files ?? []) {
    const from = file.from.startsWith('~/') ? resolve(homedir(), file.from.slice(2)) : resolve(ROOT, file.from);
    if (!existsSync(from)) {
      if (file.optional) continue;
      throw new Error(`Missing ${file.from}, which the harness copies into the sandbox`);
    }
    files.push({ to: file.to, content: new Uint8Array(readFileSync(from)) });
  }
  return files;
}

/** Whether the host holds anything a harness could sign in with: one of its variables, or one of its files. */
export function harnessHasAuth(harness: Harness, source: Record<string, string | undefined> = process.env): string[] {
  const found = Object.keys(harnessEnv(harness, source));
  for (const file of harness.files ?? []) {
    const from = file.from.startsWith('~/') ? resolve(homedir(), file.from.slice(2)) : resolve(ROOT, file.from);
    if (existsSync(from)) found.push(file.from);
  }
  return found;
}

/**
 * What `doctor` says about a harness's sign-in. In a container the agent has only what is
 * forwarded, so nothing forwarded is an error; on the local driver the runtime can still use its
 * own login on this machine.
 */
export function signIn(
  harness: Harness,
  driver: 'docker' | 'local',
  source: Record<string, string | undefined> = process.env,
): string {
  const found = harnessHasAuth(harness, source);
  if (found.length > 0) return `signs in with ${found.join(', ')}`;
  if (driver === 'local') return `nothing forwarded: ${harness.command[0]} uses your own login on this machine`;
  const files = (harness.files ?? []).map((file) => file.from);
  throw new Error(
    `no sign-in: set one of ${(harness.env ?? []).join(', ')}${files.length ? ` or create ${files.join(', ')}` : ''}`,
  );
}
