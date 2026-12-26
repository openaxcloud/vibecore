import { importEndpointForUrl } from './import-github-endpoint';
import {
  apiRequest,
  firstOrganization,
  formObject,
  isApiResponse,
  json,
  redirect,
  type EnterpriseActionArgs,
} from '~/lib/enterprise-api.server';
import { localeResponseHeaders, resolveRequestLocale } from '~/lib/i18n/request-locale';
import { estAbandonDeRequete, IMPORT_REQUEST_TIMEOUT_MS } from '~/lib/import-delai';
import { isReauthRedirect } from '~/lib/route-reauth';
import { projectIdePath } from '~/utils/project-url';

type Project = { id: string; slug?: string };
type ImportGitErrorCode = 'urlRequired' | 'inaccessible' | 'quota' | 'timeout' | 'upstream' | 'importFailed';
export type ImportGitActionData = { errorCode: ImportGitErrorCode };

export async function action({ request }: EnterpriseActionArgs) {
  const localeResolution = resolveRequestLocale(request);

  const actionError = (errorCode: ImportGitErrorCode, status: number) =>
    json<ImportGitActionData>({ errorCode }, { status, headers: localeResponseHeaders(request, localeResolution) });

  const body = formObject(await request.formData()) as {
    repositoryUrl?: string;
    branch?: string;
    name?: string;
    connectionId?: string;
  };

  const repositoryUrl = body.repositoryUrl?.trim();

  if (!repositoryUrl) {
    return actionError('urlRequired', 400);
  }

  let result: { project: Project };

  try {
    const organization = await firstOrganization(request);

    let reservationId: string | undefined;

    if (body.connectionId) {
      if (!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repositoryUrl)) {
        return actionError('inaccessible', 400);
      }

      const reservation = await apiRequest<{ reservationId: string }>(
        request,
        `/orgs/${organization.id}/projects/import/github/reservations`,
        {
          method: 'POST',
          body: JSON.stringify({ connectionId: body.connectionId, repositoryUrl }),
        },
      );

      if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(reservation?.reservationId ?? '')) {
        return actionError('upstream', 503);
      }

      reservationId = reservation.reservationId;
    }

    result = await apiRequest<{ project: Project }>(request, importEndpointForUrl(organization.id, repositoryUrl), {
      method: 'POST',

      /*
       * BUG-CREATE-005 — sans ce signal, `apiRequest` imposait ses 30 s par
       * défaut alors que le serveur s'autorise 120 s pour cloner : le client
       * raccrochait le premier sur tout dépôt un peu gros. Voir
       * `~/lib/import-delai` pour le chemin mesuré de bout en bout.
       */
      signal: AbortSignal.timeout(IMPORT_REQUEST_TIMEOUT_MS),
      body: JSON.stringify({
        repositoryUrl,
        reservationId,
        branch: body.branch?.trim() || undefined,
        name: body.name?.trim() || undefined,
      }),
    });

    return redirect(
      projectIdePath({ id: result.project.id, slug: result.project.slug, organizationSlug: organization.slug }),
    );
  } catch (error) {
    /*
     * A 3xx re-auth redirect (session expiry / MFA) must be re-thrown so the
     * framework performs the redirect. Every other API failure — invalid /
     * private / missing repo (400/404), quota exceeded (402), upstream 500 —
     * arrives as a thrown `Response` and should surface inline in the form
     * instead of crashing to the route error boundary.
     */
    if (isReauthRedirect(error) || (error instanceof Response && error.status === 401)) {
      throw error;
    }

    if (isApiResponse(error, 400) || isApiResponse(error, 404)) {
      return actionError('inaccessible', error.status);
    }

    if (isApiResponse(error, 402) || isApiResponse(error, 429)) {
      return actionError('quota', error.status);
    }

    /*
     * BUG-CREATE-005 — sans ces deux branches, un clone qui dépasse les 120 s de
     * `project-storage.ts` et un hébergeur en panne tombaient tous deux dans
     * `importFailed` : « Impossible d'importer le dépôt. Réessayez. » Le serveur
     * sait maintenant distinguer les causes (`classerEchecDImport`) — encore
     * faut-il que le client les LISE, sinon le classement ne change rien pour
     * l'utilisateur (règle 10).
     */
    if (isApiResponse(error, 504) || isApiResponse(error, 408)) {
      return actionError('timeout', error.status);
    }

    /*
     * L'abandon vient de NOUS (le budget ci-dessus) : il n'y a pas de
     * `Response`, donc aucune branche `isApiResponse` ne peut l'attraper. C'est
     * précisément par là que tombait le message générique.
     */
    if (estAbandonDeRequete(error)) {
      return actionError('timeout', 504);
    }

    if (isApiResponse(error, 502) || isApiResponse(error, 503)) {
      return actionError('upstream', error.status);
    }

    return actionError('importFailed', error instanceof Response ? error.status : 500);
  }
}
