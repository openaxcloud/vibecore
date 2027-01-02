import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '../../../tests/e2e/helpers',
  testMatch: '**/agent-wall-recovery.pw.ts',
  outputDir: '/tmp/iphone-drafts-53193231865',
  workers: 1,
  use: {
    offline: true,
    launchOptions: { executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' },
    serviceWorkers: 'block',
  },
});
