// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AIModelSelector } from './EcodeExactLandingControls';
import { PREFERRED_AI_MODEL_STORAGE_KEY } from './resolve-preferred-model';
import { createI18nInstance } from '~/lib/i18n/runtime';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe.each(['fr', 'en'] as const)('catalog card (%s)', (language) => {
  const french = language === 'fr';

  function show(models: unknown[], status = 200) {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ models }, { status })));

    const changed = vi.fn();
    render(
      <I18nextProvider i18n={createI18nInstance(language)}>
        <AIModelSelector variant="card" onModelChange={changed} />
      </I18nextProvider>,
    );

    return changed;
  }

  it('localizes the measured suffix without repeating a label as a description or promising streaming', async () => {
    const name = 'Qwen3-Coder 480B (2000 tok/s, Best for Coding)';
    const label = french ? 'Qwen3-Coder 480B (2000 tok/s, Idéal pour le code)' : name;
    const id = 'qwen3-coder-480b';
    const changed = show([{ id, name, description: name, provider: 'Cerebras', supportsStreaming: true }]);

    await screen.findByRole('option', { name: label });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: id } });
    expect(changed).toHaveBeenCalledWith(id);
    expect(localStorage.getItem(PREFERRED_AI_MODEL_STORAGE_KEY)).toBe(id);
    expect(screen.getAllByText(label)).toHaveLength(2);
    expect(screen.getByRole('status').textContent).toBe(
      french ? 'Le catalogue contient 1 modèle.' : 'The catalog lists 1 model.',
    );
    expect(document.body.textContent).not.toMatch(/streaming|diffusion en continu|is available|est disponible/i);
  });

  it.each([200, 503])('distinguishes an empty catalog from a failed request (%i)', async (status) => {
    localStorage.setItem(PREFERRED_AI_MODEL_STORAGE_KEY, 'gpt-5');

    const changed = show([], status);

    const message =
      status === 200
        ? french
          ? 'Le catalogue ne contient aucun modèle.'
          : 'The catalog lists no models.'
        : french
          ? 'Le catalogue de modèles d’IA est temporairement indisponible.'
          : 'The model catalog is temporarily unavailable.';

    await screen.findByText(message);
    expect((screen.getByRole('combobox') as HTMLSelectElement).disabled).toBe(true);
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(Boolean(screen.queryByText(/GPT-5/))).toBe(status === 503);
    expect(Boolean(screen.queryByText(/Liste indicative|Examples only/))).toBe(status === 503);
    expect(document.body.textContent).not.toMatch(
      /streaming|diffusion en continu|préférence de modèle enregistrée|preference saved/i,
    );
    expect(changed).not.toHaveBeenCalled();
    expect(localStorage.getItem(PREFERRED_AI_MODEL_STORAGE_KEY)).toBe('gpt-5');
  });
});
