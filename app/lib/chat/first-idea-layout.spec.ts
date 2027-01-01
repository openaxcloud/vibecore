import { describe, expect, it } from 'vitest';
import { firstIdeaLayout, restoreFirstIdeaLayout } from './first-idea-layout';
import { normalizeProjectPrompt, PROMPT_MAX_CHARS, PROMPT_MAX_LINES } from '~/utils/prompt-validation';

describe('first idea display', () => {
  it.each([
    'Carnet  de recettes\n\n\n  Basilic & thé',
    'Recipe book\n  Add  ingredients\n\tSave recipes',
    'Keep this\nsingle break',
    'Group  one  \n  Group two',
  ])('restores internal whitespace from validated words for %s', (original) => {
    const normalized = normalizeProjectPrompt(original);
    const layout = firstIdeaLayout(original, normalized);
    expect(layout).toMatch(/^[# \t\n]+$/);
    expect(restoreFirstIdeaLayout(normalized, layout)).toBe(original);
  });

  it('leaves ordinary prompts alone and normalizes browser line endings', () => {
    expect(firstIdeaLayout('My recipe book', 'My recipe book')).toBeUndefined();
    expect(firstIdeaLayout('My recipe\r\nbook', 'My recipe\nbook')).toBe('# #\n#');
  });

  it('discards incompatible or oversized layouts', () => {
    for (const layout of [
      undefined,
      123,
      '# # other',
      '## #',
      '# #',
      '# # # #',
      '#\n# #',
      '# # #' + ' '.repeat(PROMPT_MAX_CHARS),
    ]) {
      expect(restoreFirstIdeaLayout('My recipe book', layout)).toBeUndefined();
    }
    expect(restoreFirstIdeaLayout('My recipe book', '#' + ' '.repeat(PROMPT_MAX_CHARS - 4) + '# #')).toBeUndefined();
    expect(restoreFirstIdeaLayout('My\n\nrecipe book', '#' + '\n'.repeat(PROMPT_MAX_LINES) + '# #')).toBeUndefined();
  });
});
