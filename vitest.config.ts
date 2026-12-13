import { defineConfig } from 'vitest/config';

// The app's browser tests in browser-agent mode (factory.config.ts `testing.tool`). The e2e mode
// runs tests/*.e2e.ts with the e2e runner instead.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/support/app.ts'],
    // A live agent step calls a model: a test of several steps takes minutes, a replay seconds.
    testTimeout: 5 * 60 * 1000,
    hookTimeout: 60 * 1000,
    expect: { poll: { timeout: 5000 } },
  },
});
