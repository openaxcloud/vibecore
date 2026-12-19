import { defineConfig } from '@playwright/test';
import publication from './playwright.config';

export default defineConfig(publication, {
  grep: /preview saved B then reopen and publish that same project locally$/,
  globalSetup: '../../scripts/private-runtime-recipe/preview-republish-preflight.ts',
  projects: [{ name: 'preview-republish', testMatch: 'publication.playwright.ts' }],
});
