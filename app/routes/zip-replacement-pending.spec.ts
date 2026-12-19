import { afterEach, expect, it, vi } from 'vitest';
import { action } from './api.projects.$projectId.files.import.zip';

afterEach(() => vi.unstubAllGlobals());

it.each([
  ['fr', 'ZIP_REPLACEMENT_PENDING', 'ZIP_REPLACEMENT_PENDING', 'Conservez votre archive ZIP'],
  ['en', 'ZIP_REPLACEMENT_PENDING', 'ZIP_REPLACEMENT_PENDING', 'Keep your ZIP archive'],
  ['en', 'OTHER_CONFLICT', 'PROJECT_IMPORT_FAILED', 'could not be imported'],
])('filters the ZIP conflict in %s for %s', async (language, code, expectedCode, message) => {
  const backend = vi.fn(async () => Response.json({ code, error: 'synthetic upstream detail' }, { status: 409 }));
  vi.stubGlobal('fetch', backend);

  const request = new Request('http://localhost/api/projects/project/files/import/zip', {
    method: 'POST',
    headers: { 'accept-language': language },
    body: '{}',
  });
  const response = await action({ request, params: { projectId: 'project' } } as Parameters<typeof action>[0]).catch(
    (error: unknown) => error,
  );
  expect(response).toBeInstanceOf(Response);
  expect((response as Response).status).toBe(409);

  const payload = await (response as Response).json();
  expect(payload).toEqual({ ok: false, code: expectedCode, error: expect.stringContaining(message) });
  expect(payload.error).not.toContain('synthetic upstream detail');
  expect(backend).toHaveBeenCalledTimes(1);
});
