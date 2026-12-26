import { expect, it, vi } from 'vitest';
import { workspacePod } from '../../../packages/k8s-client/src/index.js';
import { sanitizedChildEnv } from './app.js';

it('carries only the fixture project environment through to terminal and preview', () => {
  const pod = workspacePod({
    namespace: 'fixture',
    orgId: 'o',
    projectId: 'p',
    workspaceId: 'w',
    image: 'workspace-agent:fixture',
    pvcName: 'fixture-volume',
    agentTokenSecretName: 'fixture-agent',
    plan: 'pro',
    env: { PUBLIC_DEMO: 'portfolio' },
    secretEnv: {},
  });
  const container = pod.spec?.containers?.[0];
  expect(container).toBeDefined();
  expect(container.envFrom ?? []).toEqual([]);
  const env: NodeJS.ProcessEnv = {};
  for (const entry of container.env ?? []) {
    if (entry.valueFrom?.secretKeyRef) expect(entry.valueFrom.secretKeyRef.name).toBe('fixture-agent');
    env[entry.name] = entry.valueFrom ? 'fixture-value' : entry.value;
  }
  for (const child of [sanitizedChildEnv(env), sanitizedChildEnv(env, { command: 'vite', args: [] })]) {
    expect(child.PUBLIC_DEMO).toBe('portfolio');
    for (const name of [
      'ANTHROPIC_API_KEY',
      'OPENAI_API_KEY',
      'AI_GATEWAY_SHARED_SECRET',
      'WORKSPACE_AGENT_TOKEN_SECRET',
    ])
      expect(child).not.toHaveProperty(name);
  }
});

it('permits the manager identity and refuses extra project secrets for the enrolled workspace', () => {
  const fixture = {
    namespace: 'fixture',
    orgId: 'org',
    projectId: 'p',
    workspaceId: 'w',
    image: 'workspace-agent:fixture',
    pvcName: 'fixture-volume',
    agentTokenSecretName: 'fixture-agent',
    plan: 'pro' as const,
    env: { WORKSPACE_ID: 'w' },
    secretEnv: {},
  };
  vi.stubEnv('QUALIFICATION_WORKSPACE_PROJECT', 'p');
  vi.stubEnv('QUALIFICATION_WORKSPACE_ORGANIZATION', 'org');
  try {
    expect(workspacePod(fixture).spec?.automountServiceAccountToken).toBe(false);
    expect(() => workspacePod({ ...fixture, secretEnv: { DEMO: 'fixture-ref' } })).toThrow(
      expect.objectContaining({ code: 'QUALIFICATION_WORKSPACE_ENV_REFUSED' }),
    );
    expect(() => workspacePod({ ...fixture, env: { DEMO: 'fixture' } })).toThrow(expect.objectContaining({ code: 'QUALIFICATION_WORKSPACE_ENV_REFUSED' }));
    expect(workspacePod({ ...fixture, projectId: 'other', env: { DEMO: 'fixture' } }).spec?.containers).toHaveLength(1);
  } finally {
    vi.unstubAllEnvs();
  }
});
