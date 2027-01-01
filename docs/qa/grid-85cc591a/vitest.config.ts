import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '~': resolve('app') } },
  esbuild: { jsx: 'automatic' },
  test: { environment: 'jsdom', include: ['docs/qa/grid-85cc591a/grid.proof.tsx'] },
  plugins: [
    {
      name: 'isolate-grid',
      enforce: 'pre',
      transform(code, id) {
        if (!id.endsWith('/database/DatabaseStudio.tsx')) {
          return undefined;
        }

        // Keep navigation and rendering intact. Remove editor seed, statement construction and dispatch in memory.
        const cuts = [
          /^  const \[sql, setSql\] = .*$/m,
          /^    const q = .*$/m,
          /^    setSql\(q\);$/m,
          /^    runQuery\(q\);$/m,
        ];

        for (const [i, pattern] of cuts.entries()) {
          if (code.split(pattern).length !== 2) {
            throw Error('Unexpected source structure');
          }

          code = code.replace(pattern, i === 0 ? "  const [sql, setSql] = useState('');" : '');
        }

        return code;
      },
    },
  ],
});
