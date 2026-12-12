import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { harnessEnv } from './harness.ts';
import { PROMPTS_DIR, splitFrontmatter } from './prompts.ts';

/**
 * The model behind agent steps in e2e tests, read from the frontmatter of
 * factory/prompts/e2e-verifier.md:
 * - `acp-claude`: Claude Code over ACP. A Claude API key or subscription token (`claude setup-token`).
 * - `acp-codex`: Codex over ACP. OPENAI_API_KEY, or a ChatGPT subscription saved by `codex login`.
 * - `anthropic`: the Anthropic API with ANTHROPIC_API_KEY.
 * - `openai-compatible`: any OpenAI-compatible endpoint: `baseUrl`, `model`, and the variable `apiKeyEnv` names.
 */
export type VerifierSettings = {
  provider: 'acp-claude' | 'acp-codex' | 'anthropic' | 'openai-compatible';
  /** For ACP providers, a model value the agent offers; omitted, its default. For API providers, the model id. */
  model?: string;
  baseUrl?: string;
  apiKeyEnv?: string;
  /** Provider options for API providers, such as `{ openai: { reasoningEffort: high } }`. */
  providerOptions?: Record<string, Record<string, string | number | boolean>>;
};

const PROVIDERS = ['acp-claude', 'acp-codex', 'anthropic', 'openai-compatible'] as const;
const CLAUDE_ENV = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL'];

const FILE = resolve(PROMPTS_DIR, 'e2e-verifier.md');

/** The verifier's system prompt: the body of e2e-verifier.md. */
export function verifierSystem(): string {
  return splitFrontmatter(readFileSync(FILE, 'utf8')).body;
}

/** The verifier settings, from `data` or from e2e-verifier.md, checked. */
export function verifierSettings(
  data?: Record<string, unknown>,
  env: Record<string, string | undefined> = process.env,
): VerifierSettings {
  const settings = { ...(data ?? splitFrontmatter(readFileSync(FILE, 'utf8')).data) } as VerifierSettings;
  // CI or one machine can run the verifier on another provider without editing the prompt file.
  if (!data && env.E2E_VERIFIER_PROVIDER) {
    settings.provider = env.E2E_VERIFIER_PROVIDER as VerifierSettings['provider'];
    delete settings.model;
  }
  if (!data && env.E2E_VERIFIER_MODEL) settings.model = env.E2E_VERIFIER_MODEL;
  if (!PROVIDERS.includes(settings.provider)) {
    throw new Error(`e2e verifier: provider must be one of ${PROVIDERS.join(', ')}, not ${String(settings.provider)}`);
  }
  if (settings.provider === 'openai-compatible' && (!settings.baseUrl || !settings.model || !settings.apiKeyEnv)) {
    throw new Error('e2e-verifier.md: openai-compatible needs baseUrl, model, and apiKeyEnv');
  }
  if (settings.provider === 'anthropic' && !settings.model) throw new Error('e2e-verifier.md: anthropic needs a model');
  return settings;
}

/** Host variables the verifier needs in the sandbox where the e2e suite runs. */
export function verifierEnv(
  settings: VerifierSettings,
  source: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const names = {
    'acp-claude': CLAUDE_ENV,
    'acp-codex': ['OPENAI_API_KEY', 'OPENAI_BASE_URL'],
    anthropic: ['ANTHROPIC_API_KEY'],
    'openai-compatible': settings.apiKeyEnv ? [settings.apiKeyEnv] : [],
  }[settings.provider];
  return harnessEnv({ env: names }, source);
}

/** Host files the verifier needs in the sandbox: a saved Codex login for acp-codex. */
export function verifierFiles(settings: VerifierSettings): { from: string; to: string; optional: boolean }[] {
  return settings.provider === 'acp-codex'
    ? [{ from: '~/.codex/auth.json', to: '~/.codex/auth.json', optional: true }]
    : [];
}
