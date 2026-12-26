import { build } from 'esbuild';

// The reviewed runtime artifact contains the protocol handler and the App adapter only.
await build({
  entryPoints: [new URL('./start.mjs', import.meta.url).pathname],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: process.argv[2],
});
