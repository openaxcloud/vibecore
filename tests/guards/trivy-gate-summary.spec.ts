import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { expect, it } from 'vitest';

const workflow = parse(readFileSync('.github/workflows/deploy-main.yml', 'utf8'));
const gate = Object.values<{ steps?: { name?: string; run?: string }[] }>(workflow.jobs)
  .flatMap((job) => job.steps ?? [])
  .find((step) => step.name === 'Vulnerability gate + SBOM on the exact digests (blocking)')!.run!;
const jq = execFileSync('which', ['jq'], { encoding: 'utf8' }).trim();
const finding = { Severity: 'CRITICAL', VulnerabilityID: 'PRIVATE_ID', PkgName: 'PRIVATE_PACKAGE' };
const report = (entries: object[]) => JSON.stringify({ Results: [{ Vulnerabilities: entries }] });

it.each([
  [0, report([]), 0, false, 'clear', 0],
  [1, report([finding]), 0, false, 'blocking-finding', 1],
  [1, report([]), 0, false, 'scan-error', 1],
  [1, 'invalid', 0, false, 'no-valid-report', 1],
  [0, report([]), 1, false, 'clear', 1],
  [0, report([]), 0, true, 'unknown', 0],
  [1, report([finding]), 0, true, 'unknown', 1],
] as const)('preserves the scan order and exit for case %#', (scan, json, sbom, broken, verdict, exit) => {
  const cwd = mkdtempSync(join(tmpdir(), 'gate-summary-'));
  try {
    writeFileSync(
      join(cwd, 'services.json'),
      JSON.stringify([{ service: 'web', image: 'PRIVATE_IMAGE', digest: 'PRIVATE_DIGEST' }]),
    );
    writeFileSync(
      join(cwd, 'trivy'),
      `#!/bin/sh
case " $* " in
  *' HIGH '*) echo HIGH >> order ;;
  *' CRITICAL '*) echo CRITICAL >> order; printf '%s' "$REPORT" > sbom/web.critical.json; exit "$SCAN" ;;
  *' cyclonedx '*) echo SBOM >> order; echo '{}' > sbom/web.cdx.json; exit "$SBOM" ;;
  *) exit 77 ;;
esac\n`,
      { mode: 0o700 },
    );
    writeFileSync(
      join(cwd, 'jq'),
      `#!/bin/sh
if [ "$BROKEN" = true ] && [ "$1" = -er ]; then exit 42; fi
exec "$REAL_JQ" "$@"\n`,
      { mode: 0o700 },
    );
    const result = spawnSync('bash', ['-c', gate.replaceAll('/tmp/services.json', './services.json')], {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: cwd + ':' + process.env.PATH,
        REG: 'PRIVATE',
        REPORT: json,
        SCAN: String(scan),
        SBOM: String(sbom),
        BROKEN: String(broken),
        REAL_JQ: resolve(jq),
      },
    });
    expect(result.status).toBe(exit);
    expect(readFileSync(join(cwd, 'order'), 'utf8')).toBe('HIGH\nCRITICAL\nSBOM\n');
    expect(result.stdout.split('\n').filter((line) => line.startsWith('::notice::'))).toEqual([
      `::notice::web scan=${verdict} sbom=${sbom ? 'error' : 'ok'}`,
    ]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
