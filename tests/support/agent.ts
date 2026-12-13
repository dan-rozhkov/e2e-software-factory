import { mkdirSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { inject, test as base } from 'vitest';
import { createAgentTester, fileStepCache, type AgentTester } from '@sideform/browser-agent/test';
import { modelFromEnv, type EnvModels } from '@sideform/browser-agent/explore';
import { verifierSystem } from '../../factory/src/verifier.ts';
import { RESULTS_DIR } from './app.ts';

export { expect } from 'vitest';

/** The committed cache of agent steps: a verified step replays from it without a model call. */
const cache = fileStepCache('.browser-agent/cache');
// The same rules as the e2e verifier (factory/prompts/e2e-verifier.md), so both stacks verify alike.
const instructions = verifierSystem();

type WorkerFixtures = {
  /** Headless Chromium, one per worker. */
  browser: Browser;
  /** The model of live agent steps, from OPENROUTER_API_KEY / BROWSER_AGENT_*; none without a key. */
  models: EnvModels;
};

type TestFixtures = {
  /** A fresh browser context per test, opened at the app. Plain Playwright for exact steps and checks. */
  page: Page;
  /** Agent steps on `page`: act, assert, extract. */
  agent: AgentTester;
};

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 100);
}

export const test = base.extend<{ $test: TestFixtures; $worker: WorkerFixtures }>({
  browser: [
    // oxlint-disable-next-line no-empty-pattern -- Vitest reads a fixture's dependencies from this pattern.
    async ({}, use) => {
      const browser = await chromium.launch({
        headless: true,
        ...(process.env.BROWSER_AGENT_EXECUTABLE_PATH
          ? { executablePath: process.env.BROWSER_AGENT_EXECUTABLE_PATH }
          : {}),
      });
      await use(browser);
      await browser.close();
    },
    { scope: 'worker' },
  ],
  models: [
    // oxlint-disable-next-line no-empty-pattern -- Vitest reads a fixture's dependencies from this pattern.
    async ({}, use) => {
      await use(await modelFromEnv());
    },
    { scope: 'worker' },
  ],
  page: async ({ browser, task }, use) => {
    const context = await browser.newContext({ baseURL: inject('appUrl') });
    context.setDefaultTimeout(5000);
    const page = await context.newPage();
    await page.goto('/');
    await use(page);
    if (task.result?.state === 'fail') {
      mkdirSync(RESULTS_DIR, { recursive: true });
      const path = `${RESULTS_DIR}/${slug(`${task.file.name} ${task.fullTestName}`)}.png`;
      await page.screenshot({ path, fullPage: true }).catch(() => {});
    }
    await context.close();
  },
  agent: async ({ page, models, task }, use) => {
    const file = relative(process.cwd(), task.file.filepath).split(sep).join('/');
    await use(
      createAgentTester({
        page,
        cache,
        scope: `${file} > ${task.fullTestName}`,
        instructions,
        ...(models.model ? { model: models.model } : {}),
        ...(models.judge ? { judge: models.judge } : {}),
        ...(models.providerOptions ? { providerOptions: models.providerOptions } : {}),
      }),
    );
  },
});
