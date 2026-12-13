import { defineConfig } from 'vitest/config';

// Two projects:
// - app: the app's browser tests in browser-agent mode (factory.config.ts `testing.tool`). The e2e
//   mode runs tests/*.e2e.ts with the e2e runner instead.
// - factory: the factory's own tests and the README checks. Plain Node tests: no browser, no model.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'app',
          include: ['tests/*.test.ts'],
          globalSetup: ['tests/support/app.ts'],
          // A live agent step calls a model: a test of several steps takes minutes, a replay seconds.
          testTimeout: 5 * 60 * 1000,
          hookTimeout: 60 * 1000,
          expect: { poll: { timeout: 5000 } },
        },
      },
      {
        test: {
          name: 'factory',
          include: ['tests/factory/**/*.test.ts'],
          testTimeout: 60 * 1000,
        },
      },
    ],
  },
});
