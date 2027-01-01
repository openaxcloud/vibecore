/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('~/lib/stores/settings', () => ({ LOCAL_PROVIDERS: ['Ollama'] }));

import { AgentPowerControls, type AgentPowerControlsValue } from './AgentPowerControls';
import { createI18nInstance } from '~/lib/i18n/runtime';

const powerValue: AgentPowerControlsValue = {
  highEffort: false,
  highPowerModel: false,
  extendedThinking: false,
  turboMode: false,
  buildTier: 'power',
};

function withLocale(language: 'en' | 'fr', node: React.ReactNode) {
  return <I18nextProvider i18n={createI18nInstance(language)}>{node}</I18nextProvider>;
}

afterEach(cleanup);

describe('chat controls i18n', () => {
  it.each([
    ['fr', 'Plusieurs changements liés ?'],
    ['en', 'Several related changes?'],
  ] as const)('keeps Power guidance in the mode sheet on demand (%s)', (locale, advice) => {
    const onChange = vi.fn();
    render(
      withLocale(
        locale,
        <AgentPowerControls variant="compact" value={{ ...powerValue, buildTier: 'power' }} onChange={onChange} />,
      ),
    );

    const trigger = screen.getByTestId('agent-mode-advanced');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(trigger.getAttribute('aria-describedby')).toBe(screen.getByTestId('agent-mode-hint').id);
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog').textContent).toContain(advice);
    fireEvent.click(screen.getByTestId('feuille-entree-avance'));

    const turbo = screen.getByTestId('agent-switch-turbo');
    expect(turbo.hasAttribute('disabled')).toBe(true);
    expect(turbo.textContent).toContain('Max');
    expect(turbo.title).toContain('Max');
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('uses the displayed mode names in the French Lite hint', () => {
    render(
      withLocale(
        'fr',
        <AgentPowerControls variant="compact" value={{ ...powerValue, buildTier: 'lite' }} onChange={vi.fn()} />,
      ),
    );

    expect(screen.getByTestId('agent-mode-hint').textContent).toMatch(/Lite.*Power ou Max/u);
  });

  it('renders agent power controls, long hints, and costs in French', () => {
    render(withLocale('fr', <AgentPowerControls value={powerValue} onChange={vi.fn()} estimatedCents={125} />));

    expect(screen.getByRole('radiogroup', { name: 'Mode de l’agent (Commande-Maj-I pour changer)' })).toBeTruthy();

    /* Lite, Power et Max sont des noms de produit : ils ne se traduisent pas. */
    expect(screen.getByRole('radio', { name: 'Lite' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Power' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Max' })).toBeTruthy();
    expect(screen.getByText(/1,25/u)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Avancé' }));
    expect(screen.getByRole('dialog', { name: 'Paramètres avancés de l’agent' })).toBeTruthy();
    expect(screen.getByText('Effort élevé')).toBeTruthy();
    expect(screen.getByText(/Réserve les modèles plus puissants/u)).toBeTruthy();
    expect(screen.queryByText('Advanced settings')).toBeNull();
  });

  it('keeps the English catalog available', () => {
    render(withLocale('en', <AgentPowerControls value={powerValue} onChange={vi.fn()} estimatedCents={25} />));

    expect(screen.getByRole('radio', { name: 'Power' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Advanced' })).toBeTruthy();
  });
});
