import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

function run(metadata = {}, namespace = 'project-databases') {
  const item = (kind, name, target) => ({
    kind,
    apiVersion: 'postgresql.cnpg.io/v1',
    metadata: { namespace, name },
    spec: { cluster: { name: target } },
  });

  const clusters = { kind: 'List', metadata, items: [item('Cluster', 'a')] };

  const schedules = {
    kind: 'List',
    items: [item('ScheduledBackup', 'daily', 'a'), item('ScheduledBackup', 'another', 'b')],
  };

  return spawnSync(process.execPath, [fileURLToPath(new URL('./cnpg-schedule-audit.mjs', import.meta.url))], {
    input: JSON.stringify({ clusters, schedules }),
    encoding: 'utf8',
  });
}
test('reports unmatched names only as candidates', () => {
  const result = run();
  assert.equal(result.status, 0);
  assert.deepEqual(
    JSON.parse(result.stdout).report.map((x) => x.state),
    ['present', 'unmatched'],
  );
});
test('rejects partial and mixed namespace input without a report', () => {
  for (const result of [run({ continue: 'next' }), run({}, 'wrong')]) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
  }
});
