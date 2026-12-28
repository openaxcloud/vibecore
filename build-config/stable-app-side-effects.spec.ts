import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, normalizePath } from 'vite';
import tsconfigPaths from 'vite-tsconfig-paths';
import { expect, it } from 'vitest';
import { stableAppSideEffects } from './stable-app-side-effects';

it('preserves side effects of mixed relative and tsconfig imports regardless of which loads first', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vite-side-effects-'));
  const app = join(root, 'app');

  try {
    await mkdir(app);
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ sideEffects: ['./app/start.ts', './app/relative.ts', './app/alias.ts'] }),
    );
    await writeFile(
      join(root, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { paths: { '~/*': ['./app/*'] } } }),
    );
    await writeFile(join(app, 'shared.ts'), "console.log('mixed-effect');");
    await writeFile(join(app, 'unused.ts'), "console.log('unrelated-effect');");
    await writeFile(join(app, 'relative.ts'), "import './shared'; import './unused';");
    await writeFile(join(app, 'alias.ts'), "import '~/shared';");
    await writeFile(join(app, 'start.ts'), "import './relative'; import './alias'; export const ok = true;");

    for (const last of ['alias', 'relative']) {
      let release!: () => void;

      const parsed = new Promise<void>((resolve) => {
        release = resolve;
      });
      const output = await build({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [
          tsconfigPaths({ projects: ['tsconfig.json'] }),
          stableAppSideEffects(normalizePath(app)),
          {
            name: 'vary-load-order',
            async load(id) {
              if (id.endsWith('/' + last + '.ts')) {
                await parsed;
              }
            },
            moduleParsed({ id }) {
              if (id.endsWith('/shared.ts')) {
                release();
              }
            },
          },
        ],
        build: { write: false, minify: false, rollupOptions: { input: join(app, 'start.ts') } },
      });

      if (Array.isArray(output) || !('output' in output)) {
        throw new Error('Expected one Vite build');
      }

      const js = output.output
        .filter((item) => item.type === 'chunk')
        .map((item) => item.code)
        .join('');
      expect(js.match(/mixed-effect/g) ?? [], last).toHaveLength(1);
      expect(js).not.toContain('unrelated-effect');
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
