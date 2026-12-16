import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: 'generation.playwright.ts',
  workers: 1,
  retries: 0,
  timeout: 360_000,
  use: { browserName: 'chromium', serviceWorkers: 'block', trace: 'off', screenshot: 'off', video: 'off' },
});
