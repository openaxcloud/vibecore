import test from 'node:test';
import assert from 'node:assert/strict';
import { grantStoreFor } from './grant-store.mjs';
test('authorization uses current actor, project permission, workspace, live link and provider binding', async () => {
  const scope = {
    actorId: 'owner',
    organizationId: 'org',
    projectId: 'project',
    workspaceId: 'workspace',
    connectionId: 'link',
  };
  const grant = { ...scope, permission: 'write', repositoryId: 42, installationId: 8, fullName: 'Fixture/Repo' };
  const project = {
    id: scope.projectId,
    organizationId: 'org',
    gitRepositoryUrl: 'https://github.com/Fixture/Repo.git',
  };
  const workspace = { id: scope.workspaceId, projectId: project.id };
  const connection = { id: scope.connectionId, provider: 'github', userId: 'owner', status: 'active' };
  const link = { projectId: project.id, userConnectionId: connection.id };
  const store = {
    getWorkspace: async () => workspace,
    getUserConnectionById: async () => connection,
    listProjectConnectionLinks: async () => [link],
    getConnectorOAuthCatalog: async () => ({ enabled: true }),
  };
  const perms = [];
  const get = grantStoreFor(
    { currentUser: { id: 'owner' } },
    store,
    async (req, s, id, p) => {
      assert.equal(id, project.id);
      perms.push(p);
      return project;
    },
    async () => grant,
  );
  assert.equal((await get(scope, 'write')).workspaceRemote, project.gitRepositoryUrl);
  await get(scope, 'read');
  assert.deepEqual(perms, ['projects:write', 'projects:write']);
  for (const [object, field, value] of [
    [scope, 'actorId', 'other'],
    [project, 'organizationId', 'other'],
    [workspace, 'projectId', 'other'],
    [connection, 'userId', 'other'],
    [connection, 'status', 'revoked'],
    [link, 'unlinkedAt', 'yesterday'],
    [grant, 'permission', 'read'],
    [grant, 'organizationId', 'other'],
  ]) {
    const original = object[field];
    object[field] = value;
    await assert.rejects(get(scope, 'write'), { status: 403 });
    object[field] = original;
  }
});
