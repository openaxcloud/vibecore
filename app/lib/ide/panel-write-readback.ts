type PanelSnapshot = {
  status?: string;
  project?: { id?: string };
  panel?: string;
  data?: {
    secrets?: { key: string }[];
    envVars?: { key: string; value: string; scope?: string }[];
    workflowsState?: { workflows?: { name: string; id: number }[] };
    deployments?: { id: string }[];
    selectedWorkspaceId?: string;
    portsState?: { primaryPort?: number };
  };
};

/** Check only fields returned by the normal panel GET. Never reveal secret values. */
export function confirmsPanelWrite(
  snapshot: PanelSnapshot | undefined,
  projectId: string,
  source: string,
  panel: string,
  form: FormData,
  previous?: PanelSnapshot,
  deploymentId?: string,
  workspaceId?: string,
): boolean {
  if (snapshot?.status !== 'ok' || snapshot.panel !== source || snapshot.project?.id !== projectId || !snapshot.data) {
    return false;
  }

  const data = snapshot.data;
  const key = form.get('key');

  switch (panel) {
    case 'ports': {
      const port = form.get('port');

      return (
        form.get('intent') === 'set-primary' &&
        typeof port === 'string' &&
        /^[1-9]\d{0,4}$/.test(port) &&
        Number(port) <= 65535 &&
        data.portsState?.primaryPort === Number(port)
      );
    }
    case 'database':
    case 'secrets':
      return Boolean(key && data.secrets?.some((row) => row.key === key));
    case 'env':
      if (form.get('intent') === 'delete') {
        const scope = form.get('scope') || 'production';

        return Boolean(
          key &&
            Array.isArray(data.envVars) &&
            data.envVars.every((row) => row.key !== key || (row.scope ?? 'production') !== scope),
        );
      }

      return Boolean(
        key &&
          data.envVars?.some(
            (row) =>
              row.key === key &&
              (row.scope ?? 'production') === (form.get('scope') || 'production') &&
              row.value === form.get('value'),
          ),
      );
    case 'workflows':
      return Boolean(
        data.workflowsState?.workflows?.some(
          (row) =>
            row.name === form.get('name') &&
            typeof row.id === 'number' &&
            !previous?.data?.workflowsState?.workflows?.some((old) => old.id === row.id),
        ),
      );
    case 'deployments':
      return Boolean(
        deploymentId &&
          (!workspaceId || data.selectedWorkspaceId === workspaceId) &&
          data.deployments?.some((row) => row.id === deploymentId) &&
          !previous?.data?.deployments?.some((old) => old.id === deploymentId),
      );
    default:
      return false;
  }
}
