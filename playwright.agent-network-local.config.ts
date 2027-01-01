import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: 'agent-network-feedback.spec.ts',
  fullyParallel: true,
  workers: 1,
  timeout: 60000,
  use: {
    baseURL: 'http://127.0.0.1:18201',
    serviceWorkers: 'block',
    launchOptions: { executablePath: process.env.CHROMIUM_EXECUTABLE_PATH },
  },
});
