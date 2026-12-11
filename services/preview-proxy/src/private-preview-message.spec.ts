import type { FastifyRequest } from 'fastify';
import { expect, it } from 'vitest';
import { getPreviewProxyCopy, previewProxyHtml } from './public-i18n.js';

it.each([
  ['en', 'Sign in with an account that has access to this workspace.', 'You do not have access to this preview.'],
  ['fr', 'Connectez-vous avec un compte qui a accès à cet espace de travail.', 'Vous n’avez pas accès à cet aperçu.'],
])('explains private preview sign-in and denied access in %s', (language, signIn, denied) => {
  const headers = { 'accept-language': language };
  const html = previewProxyHtml({ headers } as FastifyRequest, 'private-port');
  expect(html).toContain(`<p>${signIn}</p>`);
  expect(getPreviewProxyCopy(headers).PREVIEW_TENANT_FORBIDDEN).toBe(denied);
});
