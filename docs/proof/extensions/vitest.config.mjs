// Use the repository's offline translation setup without starting the application.
export default {
  resolve: { alias: { '~': process.cwd() + '/app' } },
  test: {
    environment: 'node',
    watch: false,
    globalSetup: ['app/lib/i18n/catalogues-vitest.global.ts'],
    setupFiles: ['app/lib/i18n/catalogues-pour-vitest.ts'],
  },
};
