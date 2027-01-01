import { execFileSync } from 'node:child_process';
import { relative } from 'node:path';
import { defineConfig } from 'vitest/config';

// Reproduce the API and agent immediately before #1228, without changing the checkout.
const legacy = process.env.BINARY_LEGACY === '1';

export default defineConfig({
  plugins: legacy
    ? [
        {
          name: 'pre-download-server',
          enforce: 'pre',
          load(id) {
            const path = relative(process.cwd(), id);

            if (['services/api/src/app.ts', 'services/workspace-agent/src/app.ts'].includes(path)) {
              return execFileSync('git', ['show', '4ffbae9df77e467d1b91be5d4ecca6f463ccc44d:' + path], {
                encoding: 'utf8',
                maxBuffer: 8_000_000,
              });
            }

            return null;
          },
        },
      ]
    : [],
  resolve: { alias: { '~': new URL('./app', import.meta.url).pathname } },
  test: { include: ['binary-import.integration.ts'], testTimeout: 30000, hookTimeout: 30000 },
});
