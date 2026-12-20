import { expect, it } from 'vitest';
import { verifiedDeploymentWorkspace } from './deployment-workspace';

it('records the workspace reported by the deployment', () => {
  expect(verifiedDeploymentWorkspace('ws-a', 'ws-a')).toBe('ws-a');
});
it.each(['ws-b', undefined, null, ''])('refuses an unrelated or absent workspace (%s)', (reported) => {
  expect(() => verifiedDeploymentWorkspace(reported, 'ws-a')).toThrow('missing or mismatched');
});
