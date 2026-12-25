import { generateKeyPairSync, verify } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { loadGithubAppInstallation } from './github-app-installation.js';

it('does not read credentials without explicit opt-in and rejects incomplete configuration', () => {
  const read = vi.fn(() => '');

  expect(loadGithubAppInstallation(undefined, read)).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  expect(loadGithubAppInstallation('1', read)).toBeUndefined();
});

it('signs a short App JWT, restricts the lease to one repository and revokes it on failure', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const seen: string[] = [];

  const request: typeof fetch = async (endpoint, init) => {
    const url = String(endpoint);
    seen.push(url);
    expect(init?.redirect).toBe('error');

    const auth = new Headers(init?.headers).get('authorization');

    if (init?.method === 'DELETE') {
      expect(auth).toBe('Bearer fixture-lease');
      return new Response(null, { status: 204 });
    }

    const [header, claims, signature] = auth!.slice(7).split('.');
    expect(
      verify('RSA-SHA256', Buffer.from(header + '.' + claims), publicKey, Buffer.from(signature, 'base64url')),
    ).toBe(true);

    const payload = JSON.parse(Buffer.from(claims, 'base64url').toString());
    expect(payload.iss).toBe('42');
    expect(payload.exp - payload.iat).toBe(270);

    if (init?.method === 'GET') {
      return Response.json({ app_id: 42, id: 17, suspended_at: null });
    }

    expect(JSON.parse(String(init?.body))).toEqual({ repository_ids: [96], permissions: { contents: 'read' } });

    return Response.json({
      token: 'fixture-lease',
      repositories: [{ id: 96 }],
      permissions: { contents: 'read' },
      expires_at: new Date(Date.now() + 3600000).toISOString(),
    });
  };

  const app = loadGithubAppInstallation(
    '1',
    (name) => (name === 'app-id' ? '42' : privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()),
    request,
  );

  const repo = { id: 96, fullName: 'example/fixture', read: true, write: false };
  const id = 17;
  const neverTransfer = vi.fn();
  await expect(
    app!.withRepositoryToken(id, 96, 'write', repo.fullName, async () => repo, neverTransfer),
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    app!.withRepositoryToken(id, 97, 'read', repo.fullName, async () => repo, neverTransfer),
  ).rejects.toMatchObject({ status: 403 });
  expect(neverTransfer).not.toHaveBeenCalled();
  expect(seen).toEqual([]);
  await expect(
    app!.withRepositoryToken(
      id,
      96,
      'read',
      repo.fullName,
      async () => repo,
      async (token, signal) => {
        expect(token).toBe('fixture-lease');
        expect(signal.aborted).toBe(false);
        throw new Error('controlled transfer failure');
      },
    ),
  ).rejects.toThrow('controlled transfer failure');
  expect(seen).toEqual([
    'https://api.github.com/repos/example/fixture/installation',
    'https://api.github.com/app/installations/17/access_tokens',
    'https://api.github.com/installation/token',
  ]);
});
