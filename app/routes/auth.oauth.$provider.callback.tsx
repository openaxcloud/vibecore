import { redirect, type LoaderFunctionArgs } from 'react-router';
import { apiBaseUrl, cookieSecure, safeReturnTo, sessionCookie } from '~/lib/enterprise-api.server';
import { destinationCreation, REGISTRATION_DRAFT_DESTINATION } from '~/utils/idee-relayee';

const oauthStateCookie = 'vc_oauth_state';
const oauthLinkCookie = 'vc_oauth_link';
const oauthReturnCookie = 'vc_oauth_return';

export async function loader({ params, request }: LoaderFunctionArgs) {
  const provider = providerName(params.provider);
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const expected = readCookie(request, oauthStateCookie);

  /*
   * Link mode (set by /auth/oauth/:provider?mode=link): bind the provider to the
   * already-signed-in user via /auth/oauth/:provider/link instead of creating a
   * new login session. On any exit we clear BOTH cookies so a stale link marker
   * can never make a subsequent plain login POST to /link.
   */
  const isLink = readCookie(request, oauthLinkCookie) === '1';

  function failure(
    reason:
      | 'access_denied'
      | 'already_linked'
      | 'invalid_callback'
      | 'temporarily_unavailable'
      | 'not_configured'
      | 'api_unreachable'
      | 'callback_failed'
      | 'bad_response'
      | 'missing_token',
  ) {
    console.error('[oauth-callback]', provider, reason);

    const creation = !isLink && destinationCreation(readCookie(request, oauthReturnCookie));

    const retryDraft =
      !isLink &&
      reason === 'access_denied' &&
      safeReturnTo(readCookie(request, oauthReturnCookie)) === REGISTRATION_DRAFT_DESTINATION;
    const target = isLink
      ? `/account-settings/connected?linkError=${provider}&detail=${reason}`
      : `/login?oauth=${provider}&error=${reason}` +
        (creation || retryDraft ? `&returnTo=${encodeURIComponent(creation || REGISTRATION_DRAFT_DESTINATION)}` : '');

    return redirect(target, { headers: clearAuthCookies() });
  }

  const providerError = url.searchParams.get('error');

  if (providerError !== null) {
    switch (providerError) {
      case 'access_denied':
      case 'admin_policy_enforced':
        throw failure('access_denied');
      case 'temporarily_unavailable':
      case 'server_error':
        throw failure('temporarily_unavailable');
      default:
        throw failure('callback_failed');
    }
  }

  if (!code || !state || expected !== `${provider}:${state}`) {
    throw failure('invalid_callback');
  }

  let response: Response;

  try {
    response = await fetch(`${apiBaseUrl()}/auth/oauth/${provider}/${isLink ? 'link' : 'callback'}`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',

        /*
         * Link mode binds to the CURRENT user, so forward their session cookie so
         * the (authenticated) /link endpoint sees request.currentUser. Login mode
         * forwards nothing — the callback issues a brand-new session.
         */
        ...(isLink ? { cookie: request.headers.get('cookie') ?? '' } : {}),
      },

      /*
       * Forward the signed state so the API can verify its HMAC signature. The
       * cookie check above already proved it round-tripped untampered; the API
       * re-validates the signature + expiry statelessly (login-CSRF protection).
       */
      body: JSON.stringify({ code, state }),
    });
  } catch {
    throw failure('api_unreachable');
  }

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const apiCode = body && typeof body === 'object' && 'code' in body ? body.code : null;

    if (isLink && response.status === 409 && apiCode === 'OAUTH_ALREADY_LINKED') {
      throw failure('already_linked');
    }

    switch (apiCode) {
      case 'OAUTH_STATE_INVALID':
      case 'OAUTH_INVALID_CALLBACK':
        throw failure('invalid_callback');
      case 'OAUTH_PROVIDER_DISABLED':
      case 'OAUTH_PROVIDER_MISSING_CREDENTIALS':
      case 'OAUTH_PROVIDER_NOT_CONFIGURED':
        throw failure('not_configured');
      default:
        throw failure('callback_failed');
    }
  }

  /*
   * Link mode succeeded — the /link endpoint returns no session token (the user
   * is already signed in); just clear the OAuth cookies and return to the account
   * page with the newly-linked provider.
   */
  if (isLink) {
    return redirect(`/account-settings/connected?linked=${provider}`, { headers: clearAuthCookies() });
  }

  let result: { token?: unknown } | null;

  try {
    result = (await response.json()) as typeof result;
  } catch {
    throw failure('bad_response');
  }

  if (!result?.token || typeof result.token !== 'string') {
    throw failure('missing_token');
  }

  /*
   * BUG-QA0930-OAUTH-OUBLIE-LA-DESTINATION — la destination gardée au départ,
   * filtrée DE NOUVEAU (un cookie peut être glissé) ; à défaut, le tableau de bord.
   */
  const destination = safeReturnTo(readCookie(request, oauthReturnCookie)) ?? '/dashboard';

  return redirect(destination, {
    headers: [['Set-Cookie', sessionCookie(result.token)], ...clearAuthCookies()],
  });
}

function clearStateCookie() {
  return `${oauthStateCookie}=; Path=/; HttpOnly; SameSite=Lax${cookieSecure()}; Max-Age=0`;
}

function clearLinkCookie() {
  return `${oauthLinkCookie}=; Path=/; HttpOnly; SameSite=Lax${cookieSecure()}; Max-Age=0`;
}

/** Every OAuth cookie cleared (state, link, return), as a Set-Cookie header tuple array. */
function clearAuthCookies(): Array<[string, string]> {
  return [
    ['Cache-Control', 'no-store'],
    ['Referrer-Policy', 'no-referrer'],
    ['Set-Cookie', clearStateCookie()],
    ['Set-Cookie', clearLinkCookie()],
    ['Set-Cookie', `${oauthReturnCookie}=; Path=/; HttpOnly; SameSite=Lax${cookieSecure()}; Max-Age=0`],
  ];
}

function providerName(value: string | undefined) {
  if (value !== 'github' && value !== 'google') {
    throw redirect('/login?oauth=unknown&error=unsupported_provider');
  }

  return value;
}

function readCookie(request: Request, name: string) {
  const value = (request.headers.get('cookie') ?? '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1);

  if (!value) {
    return undefined;
  }

  try {
    return decodeURIComponent(value);
  } catch {
    /*
     * Malformed percent-encoding in an attacker-supplied cookie must not throw a
     * URIError (uncaught 500) during the OAuth callback — treat it as absent.
     */
    return undefined;
  }
}
