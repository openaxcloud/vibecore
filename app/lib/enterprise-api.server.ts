import { createHash, createHmac } from 'node:crypto';
import { data as json, redirect, type ActionFunctionArgs, type LoaderFunctionArgs } from 'react-router';
import { getEnterpriseApiErrorCopy } from '~/lib/i18n/catalogs/enterprise-api-errors';
import { localeResponseHeaders, resolveRequestLocale } from '~/lib/i18n/request-locale';
import { json as jsonResponse } from '~/lib/json-response';
import { destinationMfa, destinationCreation } from '~/utils/idee-relayee';

const sessionCookieName = 'vc_session';

/*
 * `vite-plugin-node-polyfills` injects a browser process shim into the SSR
 * bundle (vite.config.ts globals.process=true). That shim ships `env: {}`,
 * so runtime env vars set by the K8s deployment never reach this module —
 * `process.env.SAAS_API_URL` evaluates to undefined in production.
 *
 * `process.env.NODE_ENV` is the one exception: vite's `define` inlines it as
 * a literal string at build time, so the conditional below survives the
 * polyfill. We use it to pick an in-cluster service URL by default so the
 * web pod can still reach the api pod when env wiring is missing. Runtime
 * lookups below intentionally read globalThis.process.env so the Node SSR
 * process wins over the injected browser shim. The
 * production K8s Service is `<release>-<chart>-api` in namespace `vibecore`
 * which resolves to `vibecore-vibecore-platform-api.vibecore.svc.cluster.local`.
 */
const IN_CLUSTER_API_URL = 'http://vibecore-vibecore-platform-api.vibecore.svc.cluster.local:3001';
const LOCAL_DEV_API_URL = 'http://localhost:8787';

type RuntimeProcess = {
  env?: Record<string, string | undefined>;
};

function runtimeEnv() {
  const maybeProcess = (globalThis as typeof globalThis & { process?: RuntimeProcess }).process;

  return maybeProcess?.env ?? {};
}

function envValue(key: string) {
  return runtimeEnv()[key];
}

/*
 * Public accessor for routes that need a runtime env var. Reading
 * `process.env.FOO` directly in a route is a trap: vite-plugin-node-polyfills
 * shims `process.env` to `{}` in the SSR bundle, so K8s-injected env vars are
 * invisible there. Always go through this (it reads `globalThis.process.env`).
 */
export function readEnv(key: string) {
  return envValue(key);
}

function apiBaseUrlFromHostPort() {
  const host = envValue('API_HOST')?.trim();
  const port = envValue('API_PORT')?.trim();

  if (!host && !port) {
    return undefined;
  }

  const hostname = !host || host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const normalizedHost = hostname.includes(':') && !hostname.startsWith('[') ? `[${hostname}]` : hostname;

  return `http://${normalizedHost}:${port || '3001'}`;
}

export function apiBaseUrl() {
  const fromEnv = envValue('SAAS_API_URL') ?? envValue('API_BASE_URL');

  if (fromEnv && fromEnv.length > 0) {
    return fromEnv;
  }

  const fromHostPort = apiBaseUrlFromHostPort();

  if (fromHostPort) {
    return fromHostPort;
  }

  return envValue('NODE_ENV') === 'production' ? IN_CLUSTER_API_URL : LOCAL_DEV_API_URL;
}

export function readSessionToken(request: Request) {
  const cookie = request.headers.get('cookie') ?? '';

  const match = cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${sessionCookieName}=`));

  if (!match) {
    return undefined;
  }

  const raw = match.slice(sessionCookieName.length + 1);

  try {
    return decodeURIComponent(raw);
  } catch {
    /*
     * Malformed percent-encoding in a client-supplied cookie must not 500 every
     * request; treat it as an absent/invalid token so the user can re-auth.
     */
    return undefined;
  }
}

/*
 * SHA-256 of the caller's raw session token, matching the `tokenHash` the API
 * stores per session (`@vibecore/auth` hashToken = sha256 hex). The API's
 * `GET /auth/sessions` returns each session's `tokenHash`, but no per-row
 * "current" flag; comparing this digest against those hashes lets a server
 * loader mark the caller's own session as "this device" WITHOUT shipping the
 * raw token or hash to the browser. Server-only (uses node:crypto, and the
 * token must never reach client code). Returns undefined when unauthenticated.
 */
export function currentSessionTokenHash(request: Request): string | undefined {
  const token = readSessionToken(request);

  if (!token) {
    return undefined;
  }

  return createHash('sha256').update(token).digest('hex');
}

/*
 * `Secure` is gated on NODE_ENV=production because local dev runs on
 * plain http://localhost — Secure cookies would never be sent, which
 * silently breaks the dev login flow. In production the Remix SSR pod
 * is always served over HTTPS, so the bearer-token-bearing session
 * cookie must be marked Secure to prevent a downgrade attack from
 * leaking it over an attacker-MITMed plaintext channel.
 */
const cookieSecureFlag = envValue('NODE_ENV') === 'production' ? '; Secure' : '';

/*
 * Shared with the OAuth routes so the short-lived anti-CSRF `state` cookie gets
 * the same Secure gating as the session cookie. Without it, the state cookie
 * (which the callback relies on to detect a tampered/forged provider response)
 * would be sent in cleartext on a downgraded/MITMed channel in production.
 */
export function cookieSecure() {
  return cookieSecureFlag;
}

export function sessionCookie(token: string, maxAgeSeconds?: number) {
  const maxAge = typeof maxAgeSeconds === 'number' ? `; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}` : '';

  return `${sessionCookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${cookieSecureFlag}${maxAge}`;
}

export function clearSessionCookie() {
  return `${sessionCookieName}=; Path=/; HttpOnly; SameSite=Lax${cookieSecureFlag}; Max-Age=0`;
}

/* Per-navigation binding while mandatory enrollment blocks /auth/me. */
export function creationBinding(request: Request, target: string) {
  const token = readSessionToken(request);

  return token && destinationCreation(target)
    ? createHmac('sha256', token)
        .update('landing:' + target)
        .digest('hex')
    : undefined;
}

/*
 * Platform-admin accounts created via /auth/register (or promoted via
 * PLATFORM_ADMIN_EMAILS) are forced to enroll MFA before any non-MFA
 * endpoint will respond. The API expresses this as a 403 with
 * `code: 'MFA_REQUIRED'`. Without special handling the dashboard loader
 * would surface a bare "403" to the user. Instead, transparently
 * redirect them to /mfa-setup so they can complete enrollment and
 * resume the request afterwards. The /auth/mfa/* endpoints are exempt
 * from the gate. The enrollment page also checks /auth/me, which is gated.
 */
const MFA_REQUIRED_REDIRECT_PATH = '/mfa-setup';

export type ApiRequestInit = RequestInit & {
  /*
   * When the upstream API answers 401, the default behaviour is to throw a
   * Remix redirect to `/login?returnTo=…` so authenticated loaders fall back
   * to the sign-in page instead of rendering a bare `<h1>401</h1>` shell.
   * Credential-checking routes (login, signup, password reset, MFA verify,
   * verify-email) opt out so a 401 from "wrong credentials" surfaces as a
   * form error instead of looping the user back through the sign-in flow.
   */
  redirectOn401?: boolean;
};

export function safeReturnTo(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    return undefined;
  }

  // Reject protocol-relative (//evil.com) and absolute URLs to prevent open-redirect.
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) {
    return undefined;
  }

  // Don't bounce back to auth-flow routes — those have their own UX.
  if (/^\/(login|signup|register|forgot-password|reset-password|verify-email|mfa-setup)(?:[/?#]|$)/.test(value)) {
    return undefined;
  }

  return value;
}

export function loginRedirectFromRequest(request: Request) {
  const url = new URL(request.url);
  const returnTo = `${url.pathname}${url.search}`;
  const safe = safeReturnTo(returnTo);

  return safe ? redirect(`/login?returnTo=${encodeURIComponent(safe)}`) : redirect('/login');
}

/*
 * Ferme une page de l'espace utilisateur à un visiteur non authentifié.
 *
 * LE PIÈGE que cette fonction existe pour supprimer : les autres pages de
 * l'espace utilisateur ne sont pas GARDÉES, elles sont protégées PAR ACCIDENT.
 * Leur loader appelle l'API, `apiRequest` lève `loginRedirectFromRequest` sur
 * un 401 de navigation, et la redirection tombe comme un EFFET DE BORD de la
 * récupération de données. Une page dont le loader ne lit aucune donnée serveur
 * n'est donc protégée par RIEN — mesuré : sur les 29 routes de
 * `USER_AREA_ROUTE_PREFIXES`, elles vont de 2 à 12 appels `apiRequest`, sauf
 * /workspace-settings (0) et /desktop-settings (aucun loader), qui rendaient
 * toutes deux 200 à un visiteur déconnecté.
 *
 * Le corollaire est pire que le symptôme : le jour où quelqu'un retire le
 * dernier `apiRequest` du loader d'une des vingt-sept autres, elle s'ouvre en
 * silence, sans un seul test rouge. D'où une garde EXPLICITE, qui ne dépend
 * d'aucun effet de bord.
 *
 * Le cookie ABSENT est tranché sans aller au réseau : c'est le cas courant, et
 * une page qui n'avait aucune dépendance serveur ne doit pas en gagner une
 * juste pour dire « va te connecter ». Un cookie PRÉSENT, lui, est vérifié
 * auprès de l'API : un jeton révoqué ou expiré n'est pas une session.
 */
export async function requireAuthenticatedUser(request: Request) {
  if (!readSessionToken(request)) {
    throw loginRedirectFromRequest(request);
  }

  const payload = await apiRequest<{ user?: { id?: string } }>(request, '/auth/me');

  if (!payload.user) {
    throw loginRedirectFromRequest(request);
  }

  return payload.user;
}

/*
 * Gate a page loader behind the platform-admin role. The admin console lives at
 * /admin/* and is intentionally NOT linked from the standard user navigation —
 * it is reached by direct URL only. This makes the route itself enforce the
 * role so a normal signed-in user who hits an /admin URL is bounced to their
 * dashboard and never sees the admin shell/menu, while a platform admin passes
 * through. Throws a redirect (to /login when signed-out, /dashboard when signed
 * in but not an admin); returns the admin user otherwise. Defense-in-depth on
 * top of the server API's own PLATFORM_ADMIN_REQUIRED checks.
 */
export async function requirePlatformAdmin(request: Request) {
  let user: { platformAdmin?: boolean } | undefined;

  try {
    const payload = await apiRequest<{ user?: { platformAdmin?: boolean } }>(request, '/auth/me', {
      redirectOn401: false,
    });
    user = payload.user;
  } catch {
    // Treat any failure to resolve the current user as "not authorized".
    user = undefined;
  }

  if (!user) {
    throw loginRedirectFromRequest(request);
  }

  if (!user.platformAdmin) {
    throw redirect('/dashboard');
  }

  return user;
}

/*
 * Resource routes (any path under `/api/`) are consumed by `fetch()` from the
 * browser, not by full-page navigations. Redirecting them to `/login` would
 * be transparently followed by `fetch`, leaving the caller with a 200 HTML
 * body where it expected JSON. For those routes we let the original 401
 * propagate so the client-side code can react (e.g. show an inline prompt,
 * trigger a navigation). Page loaders, by contrast, render HTML and benefit
 * from a server-side redirect to the sign-in screen.
 */
function isPageNavigation(request: Request) {
  try {
    return !new URL(request.url).pathname.startsWith('/api/');
  } catch {
    return false;
  }
}

export async function apiRequest<T = unknown>(request: Request, path: string, init: ApiRequestInit = {}) {
  const { redirectOn401 = true, ...fetchInit } = init;
  const token = readSessionToken(request);
  const headers = new Headers(fetchInit.headers);

  /*
   * Never proxy the browser's Cookie header to the API service. It may contain
   * unrelated first-party cookies and the raw locale cookie is unnecessary:
   * resolve it here, then forward only the normalized language tag. This keeps
   * the persisted/manual-cookie precedence from request-locale while limiting
   * the backend contract to the two transactionally supported locales.
   */
  headers.delete('cookie');
  headers.delete('set-cookie');

  const localeResolution = resolveRequestLocale(request);
  headers.set('accept-language', localeResolution.language === 'fr' ? 'fr' : 'en');
  headers.set('x-vibecore-locale-source', localeResolution.source);
  headers.set('accept', 'application/json');

  if (fetchInit.body && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }

  if (token && !headers.has('authorization')) {
    headers.set('authorization', `Bearer ${token}`);
  }

  const response = await fetch(`${apiBaseUrl()}${path}`, {
    ...fetchInit,
    headers,

    /*
     * Default timeout so a hung/draining api pod can't stall a Remix
     * loader/action indefinitely. Callers may still pass their own signal.
     */
    signal: fetchInit.signal ?? AbortSignal.timeout(30_000),
  });

  const contentType = response.headers.get('content-type') ?? '';
  const rawBody = await response.text();

  let payload: unknown;

  if (contentType.includes('application/json') && rawBody.length > 0) {
    try {
      payload = JSON.parse(rawBody);
    } catch {
      payload = rawBody;
    }
  } else {
    payload = rawBody;
  }

  if (!response.ok) {
    const payloadCode = typeof payload === 'object' && payload ? (payload as { code?: string }).code : undefined;

    if (
      response.status === 403 &&
      payloadCode === 'MFA_REQUIRED' &&
      !path.startsWith('/auth/mfa') &&
      isPageNavigation(request)
    ) {
      /*
       * Only redirect real page navigations to the MFA page. For /api/ resource
       * routes consumed by fetch() (same guard as the 401 branch), let the 403
       * JSON propagate so the caller can handle it instead of getting an opaque
       * redirect to an HTML page.
       */
      const url = new URL(request.url);

      if (url.pathname === MFA_REQUIRED_REDIRECT_PATH && path === '/auth/me') {
        // Let the enrollment loader distinguish the gate without redirecting to itself.
        throw new Response(null, { status: 403, headers: { 'X-Mfa-Required': '1' } });
      }

      throw redirect(destinationMfa(url.pathname + url.search));
    }

    if (response.status === 401 && redirectOn401 && isPageNavigation(request)) {
      throw loginRedirectFromRequest(request);
    }

    /*
     * Throw a real `Response` (not RR7's `data()` sentinel): callers detect
     * these via `error instanceof Response` and read them with
     * `error.clone().json()` / `error.status` (see `apiErrorMessage`,
     * `isApiResponse`, and the signup/admin action catch blocks).
     */
    /*
     * Forward the upstream Retry-After header (rate-limited 429s) so route
     * actions can tell the user the REAL wait instead of inventing one.
     * Nothing else about the upstream response leaks through.
     */
    const retryAfter = response.headers.get('retry-after');
    const errorHeaders = localeResponseHeaders(request, localeResolution);
    const copy = getEnterpriseApiErrorCopy(localeResolution.language);

    if (retryAfter) {
      errorHeaders.set('retry-after', retryAfter);
    }

    const champ = (nom: 'error' | 'message') =>
      typeof payload === 'object' && payload && typeof (payload as Record<string, unknown>)[nom] === 'string'
        ? (payload as Record<string, string>)[nom].trim()
        : '';

    /*
     * BUG-DEPLOY-DEAD-001 — certaines routes de l'API mettent le JETON dans
     * `error` et la PHRASE dans `message` :
     *
     *   { error: 'PROVIDER_NOT_CONFIGURED',
     *     message: 'Deploying to Vercel requires the following configuration:
     *               VERCEL_DEPLOY_HOOK_URL. Contact your administrator.' }
     *
     * En ne gardant que `error`, on jetait ici la seule phrase utile — et
     * l'utilisateur se retrouvait devant un jeton en majuscules, ou devant le
     * message générique de son appelant. Mesuré sur le chemin réel le 08/09 :
     * l'action de déploiement rendait « PROVIDER_NOT_CONFIGURED » tout court.
     *
     * Un `error` déjà rédigé n'est jamais touché : la substitution ne vaut que
     * lorsqu'il ressemble à un identifiant machine (MAJUSCULES et tirets bas).
     */
    const jetonSeul = /^[A-Z][A-Z0-9_]*$/u;
    const brutError = champ('error');
    const brutMessage = champ('message');
    const jetonDansError = jetonSeul.test(brutError) ? brutError : '';
    const upstreamError = jetonDansError && brutMessage ? brutMessage : brutError;

    /*
     * Et le jeton ne se PERD pas en chemin : sur ces réponses, `code` vaut
     * « API_ERROR » — l'identité réelle n'existe que dans `error`. En y
     * substituant la phrase sans reclasser le jeton, on rendait la panne
     * lisible mais anonyme, et les appelants qui la reconnaissent au code
     * (`actionablePanelFailure`) ne la voyaient plus. Mesuré : les six
     * fournisseurs non configurés étaient retombés sur le message générique.
     */
    const codeEffectif = jetonDansError && (!payloadCode || payloadCode === 'API_ERROR') ? jetonDansError : payloadCode;

    throw jsonResponse(
      {
        ok: false,
        error: upstreamError || copy.requestFailed,
        code: codeEffectif,
      },
      { status: response.status, headers: errorHeaders },
    );
  }

  return payload as T;
}

export function isApiResponse(error: unknown, status?: number): error is Response {
  return error instanceof Response && (typeof status !== 'number' || error.status === status);
}

export function isForbiddenApiResponse(error: unknown) {
  return isApiResponse(error, 403);
}

export async function apiErrorMessage(error: unknown, fallback = '') {
  if (!(error instanceof Response)) {
    return fallback;
  }

  try {
    const payload = (await error.clone().json()) as { error?: string };
    return payload.error ?? fallback;
  } catch {
    return error.statusText || fallback;
  }
}

export async function firstOrganization(request: Request) {
  const result = await apiRequest<{ organizations: Array<{ id: string; name?: string; slug?: string }> }>(
    request,
    '/orgs',
  );

  const organization = result.organizations[0];

  if (!organization) {
    const locale = resolveRequestLocale(request);

    throw jsonResponse(
      { ok: false, error: getEnterpriseApiErrorCopy(locale.language).organizationMissing },
      { status: 400, headers: localeResponseHeaders(request, locale) },
    );
  }

  return organization;
}

export async function firstOrganizationOrNull(request: Request) {
  const result = await apiRequest<{ organizations: Array<{ id: string; name?: string; slug?: string }> }>(
    request,
    '/orgs',
  );

  return result.organizations[0] ?? null;
}

export function formObject(formData: FormData) {
  return Object.fromEntries(
    [...formData.entries()].map(([key, value]) => [key, typeof value === 'string' ? value : value.name]),
  );
}

export type EnterpriseActionArgs = ActionFunctionArgs;
export type EnterpriseLoaderArgs = LoaderFunctionArgs;
export { json, redirect };
