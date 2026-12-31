import { describe, expect, it } from 'vitest';

import { cnameDisplayName } from './cname-display-name';

describe('CNAME display without zone metadata', () => {
  it.each(['shop.eu.example.test', 'app.example.test', 'shop.eu.example.co.test'])(
    'keeps the complete owner name %s',
    (hostname) => {
      expect(cnameDisplayName(hostname)).toBe(hostname);
    },
  );

  it('preserves the existing www instruction for two labels', () => {
    expect(cnameDisplayName('example.test')).toBe('www');
  });
});
