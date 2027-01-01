/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { gitlabConnector, resolveGitLabCredentials } from 'services/api/src/integrations/providers/gitlab';
import { vercelConnector } from 'services/api/src/integrations/providers/vercel';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectorApiKeyConnectButton } from './ConnectorApiKeyConnectButton';
import { GitLabOauthConnectButton } from './GitLabOauthConnectButton';
import ConnectionsTab from '~/components/@settings/tabs/connections/ConnectionsTab';
import { TAB_ALIASES } from '~/lib/settings-tab-title';
import { action as configure } from '~/routes/api.integrations.api-key.$provider.configure';
import { action as start } from '~/routes/api.integrations.oauth.$provider.connect';

const apiRequest = vi.hoisted(() => vi.fn());
vi.mock('~/lib/enterprise-api.server', () => ({ apiRequest }));
vi.mock('~/lib/stores/logs', () => ({ logStore: { logError: vi.fn(), logSystem: vi.fn() } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'fr' } }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  apiRequest.mockReset();
});

function routeLocally(provider: 'gitlab' | 'vercel', path: string, action: typeof start) {
  const local = vi.fn((url: string, init: RequestInit) => {
    expect(url).toBe(path);

    const request = new Request(new URL(url, 'http://localhost'), init);

    return action({ request, params: { provider }, context: {}, url: new URL(request.url), pattern: path });
  });
  vi.stubGlobal('fetch', local);

  return local;
}

describe('local connectors', () => {
  it('renders both account destinations with matching settings tabs', async () => {
    const local = vi.fn(async (url: string) => {
      if (url === '/api/configured-providers') {
        return Response.json({ providers: [] });
      }

      if (url === '/api/integration-requests') {
        return Response.json({ requests: [] });
      }

      throw new Error('Unexpected route');
    });
    vi.stubGlobal('fetch', local);
    render(
      <MemoryRouter initialEntries={['/settings/connections']}>
        <ConnectionsTab />
      </MemoryRouter>,
    );
    await waitFor(() => expect(local).toHaveBeenCalledTimes(2));
    expect(TAB_ALIASES.connections).toBe('connections');

    for (const name of ['GitLab', 'Vercel']) {
      const id = name.toLowerCase();
      expect(screen.getByText(name).closest('a')?.getAttribute('href')).toBe('/settings/' + id);
      expect(TAB_ALIASES[id]).toBe(id);
    }
  });

  it('starts GitLab authorization and stops at the intercepted popup', async () => {
    const path = '/api/integrations/oauth/gitlab/connect';
    const local = routeLocally('gitlab', path, start);
    const open = vi.fn(() => ({ closed: false }));
    vi.stubGlobal('open', open);

    const redirect = 'http://localhost/integrations/oauth/gitlab/callback';

    const credentials = resolveGitLabCredentials({
      INTEGRATION_GITLAB_CLIENT_ID: 'fixture-client',
      INTEGRATION_GITLAB_CLIENT_SECRET: 'unused-fixture',
      INTEGRATION_GITLAB_REDIRECT_URI: redirect,
      INTEGRATION_GITLAB_SCOPES: 'read_user',
    });

    const authorizationUrl = gitlabConnector.buildAuthorizeUrl!({ credentials: credentials!, state: 'fixture-state' });
    apiRequest.mockResolvedValueOnce({ provider: 'gitlab', authorizationUrl });
    render(<GitLabOauthConnectButton />);
    fireEvent.click(screen.getByRole('button', { name: /GitLab/ }));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect(local).toHaveBeenCalledTimes(1);
    expect(apiRequest).toHaveBeenCalledWith(expect.any(Request), path, {
      method: 'POST',
      body: '{}',
      redirectOn401: false,
    });
    expect(open).toHaveBeenCalledWith(authorizationUrl, 'e-code-gitlab-oauth', expect.any(String));

    const url = new URL(authorizationUrl);
    expect(url.origin + url.pathname).toBe('https://gitlab.com/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'fixture-client',
      redirect_uri: redirect,
      response_type: 'code',
      scope: 'read_user',
      state: 'fixture-state',
    });
    expect(screen.getByRole('status').textContent).toContain('En attente');
  });

  it('forwards the synthetic Vercel form without completing account creation', async () => {
    const path = '/api/integrations/api-key/vercel/configure';
    const local = routeLocally('vercel', path, configure);

    // Stop at the service boundary. Never invent a persisted UserConnection.
    apiRequest.mockReturnValueOnce(new Promise<never>(() => undefined));
    render(<ConnectorApiKeyConnectButton provider="vercel" displayName="Vercel" />);
    fireEvent.click(screen.getByRole('button', { name: /Vercel/ }));

    const input = screen.getByLabelText('Jeton d’accès');
    expect(input.getAttribute('type')).toBe('password');
    fireEvent.change(input, { target: { value: '  fixture-vercel-only  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer le jeton' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(1));
    expect(local).toHaveBeenCalledTimes(1);
    expect(apiRequest).toHaveBeenCalledWith(expect.any(Request), path, {
      method: 'POST',
      body: JSON.stringify({ apiKey: 'fixture-vercel-only' }),
      redirectOn401: false,
    });
    expect(screen.getByText('Validation…')).toBeTruthy();
  });

  it('parses a Vercel identity only from an injected in-memory response', async () => {
    const network = vi.fn();
    vi.stubGlobal('fetch', network);

    const fetchImpl = vi.fn(async () => Response.json({ user: { id: 'fixture-id', username: 'fixture-name' } }));
    const result = await vercelConnector.testApiKey!({ apiKey: 'fixture-vercel-only', fetchImpl });
    expect(network).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.vercel.com/v2/user',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ authorization: 'Bearer fixture-vercel-only' }),
      }),
    );
    expect(result).toEqual({
      ok: true,
      userInfo: { externalAccountId: 'fixture-id', externalAccountLabel: 'fixture-name' },
    });
  });
});
