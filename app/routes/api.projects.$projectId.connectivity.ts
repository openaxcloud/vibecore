import { apiRequest, type EnterpriseLoaderArgs } from '~/lib/enterprise-api.server';

// Confirm read access without returning project metadata or loading the workspace.
export async function loader({ request, params }: EnterpriseLoaderArgs) {
  const { projectId } = params;
  const headers = { 'Cache-Control': 'private, no-store' };

  if (!projectId) {
    return new Response(null, { status: 404, headers });
  }

  const payload = await apiRequest<{ project?: { id?: string } }>(
    request,
    `/projects/${encodeURIComponent(projectId)}`,
    {
      redirectOn401: false,
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    },
  );

  if (payload?.project?.id !== projectId) {
    return new Response(null, { status: 502, headers });
  }

  return Response.json({ projectId }, { headers });
}
