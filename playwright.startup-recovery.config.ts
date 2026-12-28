import { defineConfig } from '@playwright/test';

// Run after npm run build. Keep this suite separate from the Vite development server.
const baseURL = 'http://127.0.0.1:5197';

export default defineConfig({
  testDir: './tests/local-catalogues',
  testMatch: ['login-catalogue-recovery.spec.ts'],
  webServer: {
    command:
      'env -i PATH="$PATH" HOME=/tmp NODE_ENV=production HOST=127.0.0.1 PORT=5197 SAAS_API_URL=http://127.0.0.1:19872 node_modules/.bin/react-router-serve ./build/server/index.js',
    url: baseURL + '/login',
    reuseExistingServer: false,
  },
  workers: 1,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: 'test-results/startup-recovery/results.json' }]],
  outputDir: 'test-results/startup-recovery/artifacts',
  use: {
    serviceWorkers: 'block',
    baseURL,
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? '/usr/bin/chromium' },
    viewport: { width: 1280, height: 900 },
    screenshot: 'only-on-failure',
  },
});
