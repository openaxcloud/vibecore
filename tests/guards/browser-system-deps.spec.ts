import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const root = join(__dirname, '../..');
const action = parse(readFileSync(join(root, '.github/actions/preparer-pile-e2e/action.yml'), 'utf8'));
const workflow = parse(readFileSync(join(root, '.github/workflows/i18n-live-audit.yml'), 'utf8'));
const auditInstall = workflow.jobs['live-audit'].steps.find(
  (step: { name?: string }) => step.name === 'Install Playwright Chromium',
);
const defaultInstall = action.runs.steps.find((step: { name?: string }) => step.name === 'Install Playwright browsers');

/*
 * Execute the actual action shell. Only external installers are replaced: no apt,
 * downloads, sudo or sleep run, and the action's branching/retry logic stays real.
 */
function runInstaller(
  browsers: string,
  failures = 0,
  failWebkit = false,
  timeoutApt: false | 124 | 137 = false,
  install = defaultInstall,
) {
  const directory = mkdtempSync(join(tmpdir(), 'vibecore-browser-deps-'));
  const calls = join(directory, 'calls');
  const counter = join(directory, 'counter');

  try {
    const stub = `#!/usr/bin/env bash
{ printf '%s' "$(basename "$0")"; printf ' <%s>' "$@"; printf '\\n'; } >> "$QA_CALLS"
if [ "$(basename "$0")" = pnpm ]; then
  if [ "$3" = install-deps ]; then
    count=$(cat "$QA_COUNTER" 2>/dev/null || echo 0)
    count=$((count + 1))
    echo "$count" > "$QA_COUNTER"
    if [ "$count" -le "$QA_FAILURES" ]; then exit 1; fi
  elif [ "$3" = install ] && [ "$4" = webkit ] && [ "$QA_FAIL_WEBKIT" = 1 ]; then
    exit 1
  fi
fi
`;

    writeFileSync(
      join(directory, 'timeout'),
      `#!/usr/bin/env bash
[ "$1" = --kill-after=15s ] && [ "$2" = 6m ] || exit 96
if [ "$QA_TIMEOUT_APT" != 0 ]; then exit "$QA_TIMEOUT_APT"; fi
shift 2
exec "$@"
`,
      { mode: 0o755 },
    );

    for (const command of ['pnpm', 'sudo', 'sleep']) {
      writeFileSync(join(directory, command), stub, { mode: 0o755 });
    }
    writeFileSync(join(directory, 'browser.list.canonical'), '');
    writeFileSync(calls, '');

    const env: Record<string, string | undefined> = {
      ...process.env,
      PATH: `${directory}:${process.env.PATH}`,
      QA_CALLS: calls,
      QA_COUNTER: counter,
      QA_FAILURES: String(failures),
      QA_TIMEOUT_APT: String(timeoutApt || 0),
      QA_FAIL_WEBKIT: failWebkit ? '1' : '0',
    };

    for (const [key, value] of Object.entries(install.env ?? {})) {
      env[key] = String(value)
        .replaceAll('${{ inputs.navigateurs }}', browsers)
        .replaceAll('${{ steps.browser_apt.outputs.sources }}', join(directory, 'browser.list'));
    }

    const script = String(install.run)
      .replaceAll('${{ inputs.navigateurs }}', browsers)
      .replace(/\$\{\{ steps\.cache_navigateurs\.outputs\.[^}]+\}\}/g, 'cache-hit-fixture');
    const result = spawnSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', script], {
      cwd: root,
      env,
      encoding: 'utf8',
      timeout: 5_000,
    });

    if (result.error) {
      throw result.error;
    }

    return {
      status: result.status,
      calls: readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean),
      output: result.stdout + result.stderr,
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe('system dependencies follow the browsers actually tested', () => {
  it('installs only Chromium dependencies and still repairs binaries on a cache hit', () => {
    const result = runInstaller('chromium');
    expect(result.status).toBe(0);
    expect(result.calls).toEqual([
      'pnpm <exec> <playwright> <install-deps> <chromium>',
      'pnpm <exec> <playwright> <install> <chromium>',
    ]);
  });

  it('keeps both dependency sets and both browsers for the iOS canary', () => {
    const result = runInstaller('chromium,webkit');
    expect(result.status).toBe(0);
    expect(result.calls).toEqual([
      'pnpm <exec> <playwright> <install-deps> <chromium> <webkit>',
      'pnpm <exec> <playwright> <install> <chromium>',
      'pnpm <exec> <playwright> <install> <webkit>',
    ]);
  });

  it.each(['', 'firefox', 'chromium; exit 0'])('rejects unsupported input %j before any installer', (input) => {
    const result = runInstaller(input);
    expect(result.status).toBe(1);
    expect(result.calls).toEqual([]);
  });

  it('retries only the selected system dependencies, then installs the browser', () => {
    const result = runInstaller('chromium', 1);
    expect(result.status).toBe(0);
    expect(result.calls.filter((call) => call.includes('<install-deps>'))).toEqual([
      'pnpm <exec> <playwright> <install-deps> <chromium>',
      'pnpm <exec> <playwright> <install-deps> <chromium>',
    ]);
    expect(result.calls.some((call) => call.includes('<apt-get>'))).toBe(false);
    expect(result.calls.some((call) => call.startsWith('sudo <rm> <-rf>'))).toBe(true);
    expect(result.calls.at(-1)).toBe('pnpm <exec> <playwright> <install> <chromium>');
  });

  it('still fails after three apt failures without continuing to browser installation', () => {
    const result = runInstaller('chromium,webkit', 3);
    expect(result.status).toBe(1);
    expect(result.calls.filter((call) => call.startsWith('pnpm '))).toEqual(
      Array(3).fill('pnpm <exec> <playwright> <install-deps> <chromium> <webkit>'),
    );
  });

  it.each([124, 137] as const)('preserves hard timeout %i without cleanup or browser start', (code) => {
    const result = runInstaller('chromium', 0, false, code);
    expect(result.status).toBe(code);
    expect(result.calls).toEqual([]);
    expect(result.output).toContain('no browser tests ran on this shard');
  });

  it('preserves the existing advisory handling of a WebKit binary download failure', () => {
    const result = runInstaller('chromium,webkit', 0, true);
    expect(result.status).toBe(0);
    expect(result.output).toContain('::warning::installation de WebKit');
  });
});

describe('French audit Chromium prerequisites', () => {
  it('recovers from a transient apt error before installing Chromium', () => {
    const result = runInstaller('chromium', 1, false, false, auditInstall);
    expect(result.status).toBe(0);
    expect(result.calls.filter((call) => call.startsWith('pnpm '))).toEqual([
      'pnpm <exec> <playwright> <install-deps> <chromium>',
      'pnpm <exec> <playwright> <install-deps> <chromium>',
      'pnpm <exec> <playwright> <install> <chromium>',
    ]);
  });

  it('propagates the hard timeout before cleanup or browser installation', () => {
    const result = runInstaller('chromium', 0, false, 124, auditInstall);
    expect(result.status).toBe(124);
    expect(result.calls).toEqual([]);
  });
});
