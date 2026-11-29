import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: '.',
  testMatch: 'generated.journey.ts',
  workers: 1,
  retries: 0,
  timeout: 300000,
  reporter: 'line',
  use: {
    browserName: 'chromium',
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'block',
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
  webServer:
    process.env.PRIVATE_RECIPE_GENERATED === '1'
      ? {
          cwd: process.cwd(),
          command: 'pnpm run start:node',
          url: 'http://127.0.0.1:5173',
          reuseExistingServer: false,
          env: {
            HOST: '127.0.0.1',
            PORT: '5173',
            NODE_ENV: 'production',
            NODE_OPTIONS: '--import=./tests/private-runtime-generated/provider-fetch.mjs',
            ANTHROPIC_API_KEY: 'synthetic-recipe-only',
            API_BASE_URL: 'http://127.0.0.1:3001',
            SAAS_API_URL: 'http://127.0.0.1:3001',
          },
        }
      : undefined,
});
