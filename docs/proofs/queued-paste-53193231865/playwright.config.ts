import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.pw.ts',
  outputDir: '/tmp/queued-paste-53193231865',
  workers: 1,
  use: {
    offline: true,
    launchOptions: { executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' },
    serviceWorkers: 'block',
  },
});
