import type { LoaderFunctionArgs, MetaFunction } from 'react-router';
import { redirect } from 'react-router';
import ProjectIdeRoute, { shouldRevalidate } from './projects.$projectId.ide';
import { apiRequest } from '~/lib/enterprise-api.server';
import { buildRemainingRouteMeta, getRemainingRouteShellsCopy } from '~/lib/i18n/catalogs/remaining-route-shells';
import { loadProjectIdeData, projectVerificationFailure } from '~/lib/project-ide-loader.server';
import { canonicalAccountSlugFromParam, projectIdePath, slugifyProjectUrlSegment } from '~/utils/project-url';

type ResolveProjectResponse = {
  project: { id: string; slug: string; name: string };
  organization: { id: string; slug: string; name: string };
};

export { shouldRevalidate };

export const meta: MetaFunction<typeof loader> = ({ data, matches, params }) => {
  const rootData = matches.find((match) => match.id === 'root')?.data as { language?: string } | undefined;
  const language = rootData?.language;
  const copy = getRemainingRouteShellsCopy(language);

  const title =
    data && 'project' in data ? `${data.project.name} - E-Code IDE` : copy['remainingRoutes.projectIde.fallbackTitle'];

  const path = `/${encodeURIComponent(params.accountSlug ?? '')}/${encodeURIComponent(params.projectSlug ?? '')}`;

  return buildRemainingRouteMeta({
    title,
    description: copy['remainingRoutes.projectIde.description'],
    path,
    language,
  });
};

export async function loader({ request, params, context }: LoaderFunctionArgs) {
  const accountSlug = canonicalAccountSlugFromParam(params.accountSlug);
  const projectSlug = slugifyProjectUrlSegment(params.projectSlug ?? '');

  if (!accountSlug || !projectSlug) {
    throw new Response(null, { status: 404 });
  }

  let resolved: ResolveProjectResponse;

  try {
    resolved = await apiRequest<ResolveProjectResponse>(
      request,
      `/projects/resolve?accountSlug=${encodeURIComponent(accountSlug)}&projectSlug=${encodeURIComponent(projectSlug)}`,
    );
  } catch (error) {
    return projectVerificationFailure(request, error);
  }

  const url = new URL(request.url);

  const canonicalPath = projectIdePath(
    { id: resolved.project.id, slug: resolved.project.slug, organizationSlug: resolved.organization.slug },
    { searchParams: url.searchParams },
  );

  if (url.pathname.replace(/\/+$/, '') !== canonicalPath.split('?')[0]) {
    throw redirect(canonicalPath);
  }

  return loadProjectIdeData(request, resolved.project.id, context);
}

export default ProjectIdeRoute;
