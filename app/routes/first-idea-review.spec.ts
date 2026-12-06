import { expect, it } from 'vitest';
import { clientAction as logout } from './logout';
import { clientAction } from './projects.new';
import { firstIdea } from '~/lib/first-idea';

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
