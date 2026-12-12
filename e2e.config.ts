import { existsSync } from 'node:fs';
import type { E2EConfig } from 'e2e';
import { web } from '@e2e-dev/web';
import { claudeCode, codex } from '@e2e-dev/acp';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { verifierSettings, verifierSystem } from './factory/src/verifier.ts';

if (existsSync('.env')) process.loadEnvFile('.env');

// The verification agent's provider, model, and system prompt live in Markdown, next to the factory's other prompts.
const verifier = verifierSettings();
const system = verifierSystem();

function agent(): NonNullable<E2EConfig['agents']>[string] {
  switch (verifier.provider) {
    case 'acp-claude':
      // Claude Code signs in with ANTHROPIC_API_KEY or a subscription token (CLAUDE_CODE_OAUTH_TOKEN).
      return { executor: claudeCode({ system, ...(verifier.model ? { model: verifier.model } : {}) }) };
    case 'acp-codex':
      // Codex signs in with OPENAI_API_KEY or the ChatGPT login `codex login` saved.
      return { executor: codex({ system, ...(verifier.model ? { model: verifier.model } : {}) }) };
    case 'anthropic':
      return {
        model: createAnthropic()(verifier.model!),
        system,
        ...(verifier.providerOptions ? { providerOptions: verifier.providerOptions } : {}),
      };
    case 'openai-compatible':
      return {
        model: createOpenAICompatible({
          name: 'verifier',
          baseURL: verifier.baseUrl!,
          apiKey: process.env[verifier.apiKeyEnv!] ?? '',
        })(verifier.model!),
        system,
        ...(verifier.providerOptions ? { providerOptions: verifier.providerOptions } : {}),
      };
  }
}

const port = Number(process.env.APP_PORT ?? 5173);
// 127.0.0.1, not localhost: in the sandbox image Node resolves localhost to ::1 first.
const localUrl = `http://127.0.0.1:${port}`;

export default {
  agents: { default: agent() },
  // Codex takes longer per agent step than Claude Code: a test of several steps needs more than the default.
  ...(verifier.provider === 'acp-codex' ? { timeout: 5 * 60 * 1000 } : {}),
  targets: [
    {
      // Chromium runs next to the app: on this machine, or inside the factory's sandbox.
      engine: web(),
      app: {
        url: process.env.APP_URL ?? localUrl,
        readyUrl: localUrl,
        command: {
          executable: 'pnpm',
          args: ['dev', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
          reuseExisting: true,
          log: '.e2e/logs/app.log',
        },
      },
    },
  ],
} satisfies E2EConfig;
