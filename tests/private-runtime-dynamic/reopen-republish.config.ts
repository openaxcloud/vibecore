import { defineConfig } from '@playwright/test';
import publication from './playwright.config';

export default defineConfig(publication, {
  grep: /reopen and republish the same saved server project$/,
  projects: [{ name: 'reopen-republish', testMatch: 'publication.playwright.ts' }],
});
