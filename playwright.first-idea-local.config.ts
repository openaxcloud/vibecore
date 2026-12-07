import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:5173';
const apiURL = process.env.SAAS_API_URL ?? process.env.API_BASE_URL ?? 'http://127.0.0.1:3001';

for (const url of [baseURL, apiURL]) {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) {
    throw new Error('This recipe requires a loopback test stack.');
  }
}

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: 'dashboard.spec.ts',
  grep: /@first-idea-history/,
  workers: 1,
  timeout: 90_000,
  use: { baseURL, serviceWorkers: 'block' },
  projects: [
    { name: 'webkit-emulated', use: devices['iPhone 15 Pro'] },
    {
      name: 'chromium-mobile-local',
      use: {
        ...devices['Pixel 7'],
        viewport: { width: 390, height: 844 },
        launchOptions: { executablePath: process.env.CHROMIUM_EXECUTABLE_PATH },
      },
    },
  ],
});
