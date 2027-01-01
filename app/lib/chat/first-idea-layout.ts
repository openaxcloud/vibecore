import { normalizeProjectPrompt, PROMPT_MAX_CHARS, PROMPT_MAX_LINES } from '~/utils/prompt-validation';

/*
 * A # represents a run of visible text. Only the validated prompt supplies the words.
 * Keep this presentation metadata out of generation, moderation and replay.
 */
export function firstIdeaLayout(input: string | undefined, validated: string): string | undefined {
  if (!input || input.length > PROMPT_MAX_CHARS * 2) {
    return undefined;
  }

  const original = input.replace(/\r\n?/g, '\n').normalize('NFC').trim();

  if ((original === validated && !/[\n\t]/.test(original)) || original.length > PROMPT_MAX_CHARS) {
    return undefined;
  }

  const layout = original.replace(/[^ \t\n]+/g, '#');

  return restoreFirstIdeaLayout(validated, layout) === original ? layout : undefined;
}

export function restoreFirstIdeaLayout(validated: string, layout: unknown): string | undefined {
  if (
    typeof layout !== 'string' ||
    layout.length > PROMPT_MAX_CHARS ||
    /[^# \t\n]/.test(layout) ||
    layout.split('\n').length > PROMPT_MAX_LINES
  ) {
    return undefined;
  }

  const words = validated.match(/[^ \t\n]+/g) ?? [];

  let index = 0;

  const original = layout.replace(/#/g, () => words[index++] ?? '');

  if (index !== words.length || original.length > PROMPT_MAX_CHARS || original !== original.trim()) {
    return undefined;
  }

  return normalizeProjectPrompt(original) === validated ? original : undefined;
}
