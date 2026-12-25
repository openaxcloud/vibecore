// Constructor for an exclusively assigned qualification handler. Never wrap shared traffic.
export function qualificationIngress<T>(
  envelope: () => T | undefined | Promise<T | undefined>,
  handle: (request: Request, context: { readonly isolatedAnthropicQualification: T }) => Promise<Response>,
) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);

    if (request.method !== 'POST' || url.pathname !== '/api/chat' || url.search) {
      return qualificationDenied();
    }

    let value;

    try {
      value = await envelope();
    } catch {
      value = undefined;
    }

    if (!value) {
      return Response.json({ code: 'QUALIFICATION_UNAVAILABLE' }, { status: 503 });
    }

    return handle(request, Object.freeze({ isolatedAnthropicQualification: value }));
  };
}

export function isQualificationContext(context: unknown) {
  return Boolean(context && typeof context === 'object' && Object.hasOwn(context, 'isolatedAnthropicQualification'));
}
export function qualificationDenied() {
  return Response.json({ code: 'QUALIFICATION_ROUTE_REFUSED' }, { status: 403 });
}

/*
 * Install at a mandatory spending ingress before replica selection. Scope comes from
 * authenticated platform records. The caller must never derive it from request JSON.
 */
export async function routeQualificationSpend(
  scope: { account: string; organization: string; project: string; audience?: string },
  registry: { query(sql: string, args: string[]): Promise<{ rows: unknown[] }> },
  ordinary: () => Promise<Response>,
  qualified: () => Promise<Response>,
) {
  const { account, organization, project, audience } = scope;

  if (audience !== 'qualification' && audience !== 'ordinary') {
    return qualificationDenied();
  }

  if (![account, organization, project].every((value) => typeof value === 'string' && value.trim())) {
    return qualificationDenied();
  }

  let rows;

  try {
    ({ rows } = await registry.query(
      'SELECT account, organization, project FROM qualification_member WHERE account=$1 OR organization=$2 OR project=$3',
      [account, organization, project],
    ));
  } catch {
    return Response.json({ code: 'QUALIFICATION_UNAVAILABLE' }, { status: 503 });
  }

  if (rows.length === 0) {
    return audience === 'ordinary' ? ordinary() : qualificationDenied();
  }

  if (rows.length !== 1 || audience !== 'qualification') {
    return qualificationDenied();
  }

  const member = rows[0] as typeof scope | undefined;

  if (member?.account !== account || member.organization !== organization || member.project !== project) {
    return qualificationDenied();
  }

  try {
    return await qualified();
  } catch {
    return Response.json({ code: 'QUALIFICATION_UNAVAILABLE' }, { status: 503 });
  }
}

/*
 * Entry for a backend dedicated to signed sessions. Missing key material must
 * never select the earlier, cookie-based in-process qualification harness.
 */
export function signedQualificationIngress<T extends { dedicatedSession?: { verificationKey: unknown } }>(
  resolve: () => Promise<T | undefined>,
  handle: (request: Request, context: { readonly isolatedAnthropicQualification: T }) => Promise<Response>,
) {
  const route = qualificationIngress(async () => {
    const value = await resolve();
    return value?.dedicatedSession?.verificationKey ? value : undefined;
  }, handle);

  return (request: Request) => {
    if (request.headers.has('cookie') || !request.headers.get('authorization')?.startsWith('Bearer vcq1.')) {
      return Promise.resolve(qualificationDenied());
    }

    return route(request);
  };
}
