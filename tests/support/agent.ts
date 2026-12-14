import { mkdirSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { inject, test as base } from 'vitest';
import { attachToOpenTest, createAgentTester, fileStepCache, type AgentTester } from '@sideform/browser-agent/test';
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
  /** A fresh browser context per test, opened at the app (the MCP session's page under browse_open_test). Plain Playwright for exact steps and checks. */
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
    // Run by the MCP tool browse_open_test: the test drives the MCP server's page and leaves it
    // open where it stopped. Null in a normal run. Its context has no baseURL: open the app by its full URL.
    const attached = await attachToOpenTest();
    const appUrl = inject('appUrl');
    const context = attached?.context ?? (await browser.newContext({ baseURL: appUrl }));
    context.setDefaultTimeout(5000);
    const page = attached?.page ?? (await context.newPage());
    // The attached page belongs to another context than `context`: give it the timeout itself.
    page.setDefaultTimeout(5000);
    await page.goto(appUrl);
    await use(page);
    if (task.result?.state === 'fail') {
      mkdirSync(RESULTS_DIR, { recursive: true });
      const path = `${RESULTS_DIR}/${slug(`${task.file.name} ${task.fullTestName}`)}.png`;
      await page.screenshot({ path, fullPage: true }).catch(() => {});
    }
    if (attached) await attached.detach();
    else await context.close();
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
