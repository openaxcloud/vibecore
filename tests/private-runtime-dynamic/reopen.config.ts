import { defineConfig } from '@playwright/test';
import publication from './playwright.config';

export default defineConfig(publication, {
  grep: /reopen saved rule in a fresh authenticated editor$/,
  projects: [{ name: 'authenticated-reopen', testMatch: 'publication.playwright.ts' }],
});
