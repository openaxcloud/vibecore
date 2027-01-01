import { defineConfig } from '@playwright/test';

// Standalone loopback fixture. No registration, delivery service or model backend.
const baseURL = 'http://127.0.0.1:23340';

export default defineConfig({
  testDir: './tests/local-collaboration',
  testMatch: 'presence.playwright.ts',
  timeout: 180_000,
  expect: { timeout: 20_000 },
  workers: 2,
  fullyParallel: true,
  use: {
    baseURL,
    serviceWorkers: 'block',
    launchOptions: { executablePath: process.env.CHROMIUM_EXECUTABLE_PATH },
    screenshot: 'only-on-failure',
  },
  webServer: [
    { command: 'tsx tests/local-collaboration/api.ts', port: 23341 },
    {
      command: 'react-router dev --host 127.0.0.1 --port 23340 --strictPort',
      env: { SAAS_API_URL: 'http://127.0.0.1:23341' },
      port: 23340,
      timeout: 120_000,
    },
  ],
});
