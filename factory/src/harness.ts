import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { ROOT, type FactoryConfig, type Harness } from './config.ts';
import type { AgentPrompt } from './prompts.ts';

/** Credentials the factory keeps on the host. No harness config can forward them to an agent. */
export const NEVER_FORWARD = new Set(['GITHUB_TOKEN', 'FACTORY_GITHUB_TOKEN', 'GH_TOKEN']);

/** The harness a role names in its frontmatter. */
export function resolveHarness(config: FactoryConfig, agent: Pick<AgentPrompt, 'harness' | 'name'>): Harness {
  const harness = config.harnesses[agent.harness];
  if (!harness) {
    const known = Object.keys(config.harnesses).join(', ');
    throw new Error(`${agent.name}: unknown harness "${agent.harness}" (factory.config.ts has ${known})`);
  }
  return harness;
}

/** True when `name` matches an entry of a harness's `env`: an exact name, or `PREFIX_*`. */
function matches(patterns: string[], name: string): boolean {
  return patterns.some((pattern) => (pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : pattern === name));
}

/** The host variables a harness forwards to its agent: listed or matched, set, and never a GitHub token. */
export function harnessEnv(
  harness: Pick<Harness, 'env'>,
  source: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const patterns = harness.env ?? [];
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined || value === '' || NEVER_FORWARD.has(name)) continue;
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
