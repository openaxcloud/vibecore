import { Github } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { MetaFunction } from 'react-router';
import { Form, useActionData, useLoaderData, useNavigation } from 'react-router';
import { AppShell } from '~/components/dashboard/SaaSLayout';
import { Button } from '~/components/ui/Button';
import {
  apiRequest,
  firstOrganizationOrNull,
  json,
  redirect,
  type EnterpriseLoaderArgs,
  type EnterpriseActionArgs,
} from '~/lib/enterprise-api.server';
export { importEndpointForUrl } from '~/lib/import-github-endpoint';
import { getImportRoutesCopy } from '~/lib/i18n/catalogs/import-routes';
import { localeResponseHeaders, resolveRequestLocale } from '~/lib/i18n/request-locale';
import { action as importGit, type ImportGitActionData } from '~/lib/import-github-action.server';
import { isReauthRedirect } from '~/lib/route-reauth';

export function action(args: EnterpriseActionArgs) {
  return importGit(args);
}

const IMPORT_GIT_CANONICAL_URL = 'https://e-code.ai/import-github';

export const meta: MetaFunction<typeof loader> = ({ data, matches }) => {
  const rootData = matches.find((match) => match.id === 'root')?.data as { language?: string } | undefined;
  const language = data?.language ?? rootData?.language;
  const copy = getImportRoutesCopy(language);
  const title = copy['importRoutes.git.meta.title'];
  const description = copy['importRoutes.git.meta.description'];
  const french = language === 'fr';

  return [
    { title },
    { name: 'description', content: description },
    { property: 'og:title', content: title },
    { property: 'og:description', content: description },
    { property: 'og:type', content: 'website' },
    { property: 'og:url', content: IMPORT_GIT_CANONICAL_URL },
    { property: 'og:locale', content: french ? 'fr_FR' : 'en_US' },
    { property: 'og:locale:alternate', content: french ? 'en_US' : 'fr_FR' },
    { name: 'twitter:title', content: title },
    { name: 'twitter:description', content: description },
    { tagName: 'link', rel: 'canonical', href: IMPORT_GIT_CANONICAL_URL },
    { tagName: 'link', rel: 'alternate', hrefLang: 'en', href: `${IMPORT_GIT_CANONICAL_URL}?lang=en` },
    { tagName: 'link', rel: 'alternate', hrefLang: 'fr', href: `${IMPORT_GIT_CANONICAL_URL}?lang=fr` },
    { tagName: 'link', rel: 'alternate', hrefLang: 'x-default', href: IMPORT_GIT_CANONICAL_URL },
  ];
};

export async function loader({ request }: EnterpriseLoaderArgs) {
  const localeResolution = resolveRequestLocale(request);
  const organization = await firstOrganizationOrNull(request);

  if (!organization) {
    return redirect('/');
  }

  const result = await apiRequest<{ connections: Array<{ id: string; label: string }> }>(
    request,
    `/orgs/${organization.id}/projects/import/github/connections`,
  ).catch((error: unknown) => {
    if (isReauthRedirect(error) || (error instanceof Response && error.status === 401)) {
      throw error;
    }

    return null;
  });

  return json(
    { language: localeResolution.language, connections: result?.connections ?? null },
    { headers: localeResponseHeaders(request, localeResolution) },
  );
}

export default function ImportGithubPage() {
  const { i18n } = useTranslation();
  const copy = getImportRoutesCopy(i18n.resolvedLanguage ?? i18n.language);
  const actionData = useActionData<typeof action>() as ImportGitActionData | undefined;
  const { connections } = useLoaderData<typeof loader>();
  const navigation = useNavigation();
  const importing = navigation.state === 'submitting';
  const actionError = actionData?.errorCode ? copy[`importRoutes.git.error.${actionData.errorCode}`] : null;

  return (
    <AppShell title={copy['importRoutes.git.page.title']} description={copy['importRoutes.git.page.description']}>
      <div className="w-full max-w-full rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-4 sm:p-6">
        <Github className="mb-4 h-6 w-6 text-bolt-elements-textTertiary" aria-hidden />
        {actionError ? (
          <p role="alert" className="mb-4 text-sm text-[var(--status-error-text)]">
            {actionError}
          </p>
        ) : null}
        <Form method="post" className="grid min-w-0 gap-4">
          {connections?.length ? (
            <label className="grid min-w-0 gap-2 text-sm font-medium">
              {copy['importRoutes.git.form.connection']}
              <select className="min-h-11 w-full min-w-0 text-base sm:text-sm" name="connectionId" defaultValue="">
                <option value="">{copy['importRoutes.git.form.publicAccess']}</option>
                {connections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p role="status" className="text-sm">
              {connections === null
                ? copy['importRoutes.git.form.connectionsUnavailable']
                : copy['importRoutes.git.form.noConnection']}
            </p>
          )}
          <label className="grid min-w-0 gap-2 text-sm font-medium">
            {copy['importRoutes.git.form.repositoryUrl']}
            <input
              className="min-h-11 w-full min-w-0 rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-3 text-base outline-none sm:text-sm"
              name="repositoryUrl"
              type="url"
              required
              placeholder={copy['importRoutes.git.form.repositoryPlaceholder']}
            />
          </label>
          <label className="grid min-w-0 gap-2 text-sm font-medium">
            {copy['importRoutes.git.form.branch']}
            <input
              className="min-h-11 w-full min-w-0 rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-3 text-base outline-none sm:text-sm"
              name="branch"
              placeholder={copy['importRoutes.git.form.branchPlaceholder']}
            />
          </label>
          <label className="grid min-w-0 gap-2 text-sm font-medium">
            {copy['importRoutes.git.form.projectName']}
            <input
              className="min-h-11 w-full min-w-0 rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-3 text-base outline-none sm:text-sm"
              name="name"
              placeholder={copy['importRoutes.git.form.projectPlaceholder']}
            />
          </label>
          <Button
            type="submit"
            className="min-h-11 w-full whitespace-normal sm:w-fit"
            disabled={importing}
            aria-busy={importing}
          >
            {importing ? copy['importRoutes.git.form.importing'] : copy['importRoutes.git.form.submit']}
          </Button>
          {importing ? (
            <div
              className="h-1 w-full overflow-hidden rounded-full bg-bolt-elements-background-depth-1"
              role="progressbar"
              aria-label={copy['importRoutes.git.form.progress']}
            >
              <div className="h-full w-full animate-pulse rounded-full bg-[var(--vc-ide-accent-action)]" />
            </div>
          ) : null}
        </Form>
      </div>
    </AppShell>
  );
}
