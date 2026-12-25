// Existing-project adapter. The route supplies its ordinary requireProject guard and
// the binding loaded from an independent server-managed repository-grant store.
export function grantStoreFor(request, store, requireProject, getBinding) {
  return async (scope, permission) => {
    const deny = () => {
      throw Object.assign(new Error('REPOSITORY_ACCESS_DENIED'), { status: 403 });
    };
    if (!request.currentUser || request.currentUser.id !== scope.actorId) deny();
    // Both import and push are project mutations, even when GitHub only grants read access for clone.
    const project = await requireProject(request, store, scope.projectId, 'projects:write');
    if (!project || project.deletedAt || project.organizationId !== scope.organizationId) deny();
    const [workspace, connection, links, catalog] = await Promise.all([
      store.getWorkspace(scope.workspaceId),
      store.getUserConnectionById(scope.connectionId),
      store.listProjectConnectionLinks(project.id),
      store.getConnectorOAuthCatalog('github'),
    ]);
    if (
      !workspace ||
      workspace.projectId !== project.id ||
      catalog?.enabled === false ||
      connection?.userId !== request.currentUser.id ||
      connection.provider !== 'github' ||
      connection.status !== 'active' ||
      connection.revokedAt ||
      !links.some(
        (link) => link.projectId === project.id && link.userConnectionId === connection.id && !link.unlinkedAt,
      )
    )
      deny();
    const grant = await getBinding(project.id, workspace.id, connection.id);
    if (
      !grant ||
      grant.revokedAt ||
      grant.projectId !== project.id ||
      grant.workspaceId !== workspace.id ||
      grant.organizationId !== project.organizationId ||
      grant.connectionId !== connection.id ||
      grant.actorId !== request.currentUser.id ||
      !(grant.permission === 'write' || (grant.permission === 'read' && permission === 'read'))
    )
      deny();
    return { ...grant, active: true, workspaceRemote: workspace.gitRepositoryUrl ?? project.gitRepositoryUrl };
  };
}
