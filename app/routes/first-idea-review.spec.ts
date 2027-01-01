import { expect, it, vi } from 'vitest';
import { clientAction as logout } from './logout';
import { clientAction } from './projects.new';
import { firstIdea } from '~/lib/first-idea';
import { CLE_DATE, CLE_IDEE, CLE_INTENTION, prepareIdeaHandoff } from '~/utils/idee-relayee';

it('clears only the submitted ordinary draft after a project redirect', async () => {
  const initial = { userId: 'a', entry: 'one', text: 'Synthetic' };
  const request = new Request('http://localhost/projects/new');

  const run = (serverAction: () => Promise<unknown>) =>
    clientAction({ request, serverAction } as Parameters<typeof clientAction>[0]);
  firstIdea.current = initial;
  await run(async () => ({ error: 'synthetic failure' }));
  expect(firstIdea.current).toBe(initial);

  const redirect = Response.redirect('http://localhost/');
  const success = new Response(null, { status: 302, headers: { location: '/projects/demo/ide' } });
  await expect(
    run(async () => {
      throw redirect;
    }),
  ).rejects.toBe(redirect);
  expect(firstIdea.current).toBe(initial);
  await expect(
    run(async () => {
      throw success;
    }),
  ).rejects.toBe(success);
  expect(firstIdea.current).toBeNull();

  const newer = { ...initial, text: 'Newer' };
  firstIdea.current = initial;
  await expect(
    run(async () => {
      firstIdea.current = newer;
      throw success;
    }),
  ).rejects.toBe(success);
  expect(firstIdea.current).toBe(newer);
  await logout({ serverAction: async () => ({}) } as Parameters<typeof logout>[0]);
  expect(firstIdea.current).toBeNull();
});

it('keeps the exact homepage idea for manual retry until its own IDE redirect', async () => {
  const text = '  Créer  un carnet 🧪 & idées\nA + B % # ? é é  ';

  const values = new Map([
    [CLE_IDEE, text],
    [CLE_INTENTION, '1'],
    [CLE_DATE, String(Date.now())],
  ]);
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };

  const resume = (user = 'alice') => prepareIdeaHandoff(storage, user, () => 'attempt');

  const post = (id: string, result: Response) => {
    const request = new Request('http://localhost/projects/new', {
      method: 'POST',
      body: new URLSearchParams({ prompt: text, ideaHandoffId: id }),
    });
    const serverAction = async () => {
      if (result.headers.has('Location')) {
        throw result;
      }

      return result;
    };

    return clientAction({ request, serverAction } as Parameters<typeof clientAction>[0]);
  };

  vi.stubGlobal('sessionStorage', storage);

  try {
    expect(resume()).toEqual({ id: 'attempt', text, autoSubmit: true });

    for (const status of [503, 503, 403]) {
      await post('attempt', new Response(null, { status }));
      expect(resume('bob')).toBeNull();
      expect(resume()).toEqual({ id: 'attempt', text, autoSubmit: false });
    }

    for (const location of ['/login', '/mfa-setup', '/projects/demo/ide?promptQueueError=failed']) {
      const redirect = new Response(null, { status: 302, headers: { location } });
      await expect(post('attempt', redirect)).rejects.toBe(redirect);
      expect(resume()).toEqual({ id: 'attempt', text, autoSubmit: false });
    }

    const accepted = new Response(null, { status: 302, headers: { location: '/@org/demo' } });
    await expect(post('older', accepted)).rejects.toBe(accepted);
    expect(values.get(CLE_IDEE)).toBe(text);
    await expect(post('attempt', accepted)).rejects.toBe(accepted);
    expect(values.size).toBe(0);
    expect(resume()).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});
