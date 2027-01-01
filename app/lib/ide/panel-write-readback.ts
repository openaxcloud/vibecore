import { validPublicationId } from '../../components/deploy/publication-selection';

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
  deploymentId?: unknown,
  workspaceId?: string,
): boolean {
  if (snapshot?.status !== 'ok' || snapshot.panel !== source || snapshot.project?.id !== projectId || !snapshot.data) {
    return false;
  }

  const data = snapshot.data;
  const key = form.get('key');

  switch (panel) {
    case 'database':
    case 'secrets':
      return Boolean(key && data.secrets?.some((row) => row.key === key));
    case 'env':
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
        validPublicationId(deploymentId) &&
          (!workspaceId || data.selectedWorkspaceId === workspaceId) &&
          data.deployments?.filter((row) => row.id === deploymentId).length === 1 &&
          !previous?.data?.deployments?.some((old) => old.id === deploymentId),
      );
    default:
      return false;
  }
}
