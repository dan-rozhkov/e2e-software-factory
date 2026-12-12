import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { ROOT } from './config.ts';

export type AgentName = 'planner' | 'implementer' | 'reviewer' | 'merger';

/** Agent settings, read from the frontmatter of `factory/prompts/<agent>/system.md`. */
export type AgentSettings = {
  /** A key of `harnesses` in factory.config.ts: the ACP agent that runs this role. */
  harness: string;
  /** A model the harness offers, such as `claude-opus-5-5`. Omitted: the harness's default. */
  model?: string;
  /** Reasoning effort, when the harness offers it as a session option. */
  effort?: string;
  /** How long one prompt may run before the factory cancels it. Default one hour. */
  timeoutMs?: number;
  /** The agent may read and run commands but not edit files: edit permissions are refused. */
  readOnly?: boolean;
};

export type AgentPrompt = AgentSettings & { name: AgentName; system: string };

export const PROMPTS_DIR = resolve(ROOT, 'factory/prompts');

export function splitFrontmatter(text: string): { data: Record<string, unknown>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return { data: {}, body: text.trim() };
  return { data: (parse(match[1]!) as Record<string, unknown>) ?? {}, body: text.slice(match[0].length).trim() };
}

export function loadAgentPrompt(name: AgentName): AgentPrompt {
  const file = resolve(PROMPTS_DIR, name, 'system.md');
  const { data, body } = splitFrontmatter(readFileSync(file, 'utf8'));
  if (typeof data.harness !== 'string') throw new Error(`${file}: frontmatter needs a \`harness\``);
  return { ...(data as AgentSettings), name, system: body };
}

/**
 * Renders `factory/prompts/<agent>/<template>.md`. `{{name}}` and `{{name.path}}`
 * are replaced with values from `vars`; a missing value fails loudly so a typo in a
 * prompt never reaches an agent as an empty string.
 */
export function renderTask(name: AgentName, template: string, vars: Record<string, unknown>): string {
  const file = resolve(PROMPTS_DIR, name, `${template}.md`);
  if (!existsSync(file)) throw new Error(`Missing prompt template ${file}`);
  const { body } = splitFrontmatter(readFileSync(file, 'utf8'));
  return body.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_match, path: string) => {
    let value: unknown = vars;
    for (const key of path.split('.')) value = (value as Record<string, unknown> | undefined)?.[key];
    if (value === undefined || value === null) throw new Error(`${file}: no value for {{${path}}}`);
    return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  });
}
