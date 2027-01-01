import { defineConfig } from '@playwright/test';

/*
 * From the repository root, after pnpm build:
 * pnpm exec playwright test -c tests/panel-history/playwright.config.ts
 */
const baseURL = 'http://127.0.0.1:3910';
const api = 'http://127.0.0.1:3911';

export default defineConfig({
  testMatch: ['navigation.playwright.ts', 'reconnect.playwright.ts'],
  workers: 1,
  timeout: 90000,
  expect: { timeout: 10000 },
  use: {
    baseURL,
    serviceWorkers: 'block',
    actionTimeout: 10000,
    launchOptions: { executablePath: process.env.CHROMIUM_EXECUTABLE_PATH },
  },
  webServer: [
    { command: 'node --import tsx api.ts', url: api },
    {
      cwd: '../..',
      command: 'node_modules/.bin/react-router-serve build/server/index.js',
      env: { HOST: '127.0.0.1', PORT: '3910', SAAS_API_URL: api, API_BASE_URL: api },
      port: 3910,
    },
  ],
});
