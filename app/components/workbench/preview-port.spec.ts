import { describe, expect, it } from 'vitest';
import { previewPortIndex } from './preview-port';

const app = { port: 4166, baseUrl: 'https://app.example.test', ready: true, serving: true };
const stale = { ...app, port: 3000, ready: false, serving: false };
const other = { ...app, port: 5173 };

describe('preview port selection', () => {
  it('prefers the only serving app over a lower port and an obsolete preference', () => {
    expect(previewPortIndex([stale, app], 3000)).toBe(1);
    expect(
      previewPortIndex([
        { ...stale, ready: true },
        { ...app, ready: false },
      ]),
    ).toBe(1);
  });

  it('does not infer intent from numeric order when multiple servers are plausible', () => {
    expect(previewPortIndex([other, app])).toBe(-1);
    expect(previewPortIndex([other, app], 3000)).toBe(-1);
    expect(previewPortIndex([app, other], 4166)).toBe(0);
    expect(previewPortIndex([other, app], 4166)).toBe(1);
  });

  it('honors an explicit selection of a starting server while it is present', () => {
    expect(previewPortIndex([stale, app], 3000, true)).toBe(0);
    expect(previewPortIndex([app], 3000, true)).toBe(0);
    expect(previewPortIndex([], 3000, true)).toBe(-1);
  });
});
