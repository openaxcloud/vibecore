import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';

import { consensusDetailLabel } from './consensus-detail-label';

const key = ((value: string) => value) as TFunction;

describe('Studio consensus labels', () => {
  it.each([
    ['decision', 'accepted'],
    ['claim', 'risk'],
    ['severity', 'medium'],
    ['conflict', 'verification-gap'],
  ] as const)('resolves known %s codes only in their own field', (field, code) => {
    expect(consensusDetailLabel(key, field, code)).toBe(`chat.consensus.detail.${code}`);
    expect(consensusDetailLabel(key, field, 'new-code')).toBe('new-code');
    expect(consensusDetailLabel(key, field, 'constructor')).toBe('constructor');
    expect(consensusDetailLabel(key, field, field === 'decision' ? 'risk' : 'accepted')).toBe(
      field === 'decision' ? 'risk' : 'accepted',
    );
  });
});
