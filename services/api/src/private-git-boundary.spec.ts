import git from 'isomorphic-git';
import { describe, expect, it, vi } from 'vitest';
import { privateGitBoundary } from './private-git-boundary.js';

describe('private Git API diagnostics', () => {
  it.each([
    [401, 'GITHUB_TOKEN_REJECTED'],
    [403, 'GITHUB_REQUEST_FORBIDDEN'],
    [503, 'PRIVATE_GIT_UNAVAILABLE'],
  ])('keeps status %i and discards provider details', async (status, code) => {
    const marker = 'fixture-only-provider-detail';

    const broker = privateGitBoundary({
      reserve: vi.fn(),
      importReserved: vi.fn(),
      activate: vi.fn(),
      push: () => {
        throw Object.assign(new Error(marker), { status });
      },
    });

    const result = broker!.push({ actorId: 'fixture', projectId: 'p', organizationId: 'o', branch: 'main' });

    await expect(result).rejects.toMatchObject({ statusCode: status, code });
    await expect(result).rejects.not.toThrow(marker);
  });

  it.each([
    new git.Errors.PushRejectedError('tag-exists'),
    Object.assign(new Error('not-fast-forward'), { status: 409 }),
    { code: 'PushRejectedError', data: { reason: 'not-fast-forward' } },
  ])('does not infer a branch conflict from another refusal or an untrusted payload', async (failure) => {
    const broker = privateGitBoundary({
      reserve: vi.fn(),
      importReserved: vi.fn(),
      activate: vi.fn(),
      push: vi.fn().mockRejectedValue(failure),
    });

    const result = broker!.push({ actorId: 'fixture', projectId: 'p', organizationId: 'o', branch: 'main' });
    await expect(result).rejects.toMatchObject({ statusCode: 500, code: 'PRIVATE_GIT_UNAVAILABLE' });
  });
});
