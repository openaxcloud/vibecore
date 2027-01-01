import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

// Run the exact API handlers with controlled authorization and agent transport.
// Actual child lifecycle tests live in workspace-agent/debugger-process.spec.ts.
const source = readFileSync(new URL('../app.ts', import.meta.url), 'utf8');
const tree = ts.createSourceFile('app.ts', source, ts.ScriptTarget.Latest, true);
const declarations = new Map<string, ts.Expression>();
const handlers = new Map<string, ts.Expression>();
function visit(node: ts.Node) {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
    declarations.set(node.name.text, node.initializer);
  }
  if (
    ts.isCallExpression(node) &&
    node.expression.getText(tree) === 'app.post' &&
    ts.isStringLiteral(node.arguments[0])
  ) {
    handlers.set(node.arguments[0].text, node.arguments[1]);
  }
  ts.forEachChild(node, visit);
}
visit(tree);
function harness(path: string) {
  const binding = {
    parse: (_schema: unknown, value: unknown) => value,
    workspaceParams: {},
    runtimeCommandSchema: { extend: () => ({}) },
    z: { literal: () => ({}), string: () => ({ uuid: () => ({}) }) },
    authorizeRuntimeWorkspace: vi
      .fn()
      .mockResolvedValue({ workspaceId: 'authorized-workspace', organizationId: 'synthetic-org' }),
    isTerminalAccessRevoked: vi.fn().mockResolvedValue(false),
    detectCommandAbuse: vi.fn().mockReturnValue(null),
    appPublicEnglish: (key: string) => key,
    agentRequest: vi.fn(),
    shouldUseLocalRuntimeFallback: vi.fn().mockReturnValue(false),
    stopLocalRuntimeProcess: vi.fn(),
    runLocalRuntimeCommand: vi.fn(),
  };
  const expression = handlers.get(path)!;
  const resolved = ts.isIdentifier(expression) ? declarations.get(expression.text)! : expression;
  const shared = declarations.get('runRuntimeCommand')!.getText(tree);
  const compiled = ts.transpileModule(`const runRuntimeCommand = ${shared}; return (${resolved.getText(tree)});`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const handler = new Function(...Object.keys(binding), compiled)(...Object.values(binding));
  const reply = {
    status: 0,
    code(code: number) {
      this.status = code;
      return this;
    },
    send: (body: unknown) => body,
  };
  return {
    binding,
    reply,
    run: (previewInstance?: string) =>
      handler(
        {
          params: { workspaceId: 'requested-workspace', id: 'opaque' },
          body: {
            previewInstance,
            command: 'synthetic',
            background: true,
            operationId: '00000000-0000-4000-8000-000000000001',
          },
        },
        reply,
      ),
  };
}

describe('runtime process API contract — controlled dependencies', () => {
  const kill = '/api/runtime/workspaces/:workspaceId/processes/:id/kill';
  const launch = '/api/runtime/workspaces/:workspaceId/sessions/v1/start';
  it('propagates killed:false instead of unconditional 204', async () => {
    const h = harness(kill);
    h.binding.agentRequest.mockResolvedValue({ killed: false, id: 'opaque' });
    expect(await h.run()).toEqual({ killed: false, id: 'opaque' });
    expect(h.reply.status).toBe(409);
    expect(h.binding.authorizeRuntimeWorkspace).toHaveBeenCalledWith(
      expect.anything(),
      'requested-workspace',
      'workspaces:write',
    );
    expect(h.binding.agentRequest).toHaveBeenCalledWith('authorized-workspace', '/processes/opaque/kill', {
      method: 'POST',
    });
  });
  it('forwards the launch identity only to the authorized agent and never falls back to a different process', async () => {
    const h = harness(kill);
    h.binding.agentRequest.mockRejectedValue(new Error('agent unavailable'));
    h.binding.shouldUseLocalRuntimeFallback.mockReturnValue(true);
    await expect(h.run('original-launch')).rejects.toThrow('agent unavailable');
    expect(h.binding.agentRequest).toHaveBeenCalledWith('authorized-workspace', '/processes/opaque/kill', {
      method: 'POST',
      body: JSON.stringify({ previewInstance: 'original-launch' }),
    });
    expect(h.binding.stopLocalRuntimeProcess).not.toHaveBeenCalled();
  });
  it('returns confirmed termination explicitly', async () => {
    const h = harness(kill);
    h.binding.agentRequest.mockResolvedValue({ killed: true, id: 'opaque' });
    expect(await h.run()).toEqual({ killed: true, id: 'opaque' });
    expect(h.reply.status).toBe(200);
  });
  for (const path of [launch, kill]) {
    it(`does not execute ${path} after authorization rejects`, async () => {
      const h = harness(path);
      h.binding.authorizeRuntimeWorkspace.mockRejectedValue(new Error('synthetic forbidden'));
      await expect(h.run()).rejects.toThrow('synthetic forbidden');
      expect(h.binding.agentRequest).not.toHaveBeenCalled();
    });
  }
  it('preserves terminal revocation for background launches', async () => {
    const h = harness(launch);
    h.binding.isTerminalAccessRevoked.mockResolvedValue(true);
    await expect(h.run()).rejects.toMatchObject({ statusCode: 403, code: 'TERMINAL_ACCESS_DENIED' });
    expect(h.binding.agentRequest).not.toHaveBeenCalled();
  });
  it('does not fabricate a local background launch when the agent is unavailable', async () => {
    const h = harness(launch);
    h.binding.agentRequest.mockRejectedValue(new Error('synthetic agent unavailable'));
    h.binding.shouldUseLocalRuntimeFallback.mockReturnValue(true);
    await expect(h.run()).rejects.toMatchObject({ statusCode: 503, code: 'DEBUG_AGENT_INCOMPATIBLE' });
    expect(h.binding.agentRequest.mock.calls.every((call) => call[1] === '/sessions/capabilities')).toBe(true);
    expect(h.binding.runLocalRuntimeCommand).not.toHaveBeenCalled();
  });
  it('preserves the opaque identity returned by the authorized agent', async () => {
    const h = harness(launch);
    h.binding.agentRequest.mockImplementation(async (_workspace, path) =>
      path === '/sessions/capabilities' ? { trackedSessions: 1 } : { id: 'opaque', status: 'running' },
    );
    expect(await h.run()).toEqual({ processId: 'opaque', status: 'running' });
    expect(h.binding.agentRequest.mock.calls.map((call) => call[1])).toEqual([
      '/sessions/capabilities',
      '/sessions/v1/start',
    ]);
  });
});

describe('tracked-session compatibility admission', () => {
  for (const capability of [undefined, {}, { trackedSessions: '1' }, { trackedSessions: 0 }, { trackedSessions: 2 }]) {
    it(`fails closed for unsupported capability ${JSON.stringify(capability)}`, async () => {
      const h = harness('/api/runtime/workspaces/:workspaceId/commands');
      h.binding.agentRequest.mockResolvedValue(capability);
      await expect(h.run()).rejects.toMatchObject({ statusCode: 503, code: 'DEBUG_AGENT_INCOMPATIBLE' });
      expect(h.binding.agentRequest.mock.calls.map((call) => call[1])).toEqual(['/sessions/capabilities']);
      expect(h.binding.runLocalRuntimeCommand).not.toHaveBeenCalled();
    });
  }
  it('never falls back to legacy commands when a rollout replaces the agent after admission', async () => {
    const h = harness('/api/runtime/workspaces/:workspaceId/commands');
    h.binding.agentRequest.mockImplementation(async (_workspace, path) => {
      if (path === '/sessions/capabilities') return { trackedSessions: 1 };
      throw new Error('Synthetic old agent has no versioned endpoint');
    });
    await expect(h.run()).rejects.toThrow('Synthetic old agent has no versioned endpoint');
    expect(h.binding.agentRequest.mock.calls.map((call) => call[1])).toEqual([
      '/sessions/capabilities',
      '/sessions/v1/start',
    ]);
    expect(h.binding.runLocalRuntimeCommand).not.toHaveBeenCalled();
  });
});
