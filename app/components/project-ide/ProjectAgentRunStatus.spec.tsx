/**
 * @vitest-environment jsdom
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectAgentRunStatus } from './ProjectAgentRunStatus';
import { workspaceMiscEn, workspaceMiscFr } from '~/lib/i18n/catalogs/workspace-misc';

function renderRunStatus(onStop = vi.fn(), preparing = false, language = 'en') {
  const i18n = createInstance();

  void i18n.use(initReactI18next).init({
    lng: language,
    fallbackLng: 'en',
    resources: {
      en: { translation: workspaceMiscEn },
      fr: { translation: workspaceMiscFr },
    },
    initAsync: false,
  });

  render(
    <I18nextProvider i18n={i18n}>
      <ProjectAgentRunStatus stopLabel="Stop Claude" onStop={onStop} preparing={preparing} />
    </I18nextProvider>,
  );
}

describe('<ProjectAgentRunStatus />', () => {
  afterEach(() => {
    cleanup();
  });

  it('anchors the stop action in a labelled AI agent status bar', () => {
    renderRunStatus();

    expect(screen.getByTestId('project-agent-run-status')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('AI is working');
    expect(screen.getByRole('status').textContent).toContain('Follow the reply here.');
    expect(screen.getByRole('button', { name: 'Stop Claude' })).toBeTruthy();
  });

  it('calls the stop handler from the status bar action', () => {
    const onStop = vi.fn();

    renderRunStatus(onStop);

    fireEvent.click(screen.getByRole('button', { name: 'Stop Claude' }));

    expect(onStop).toHaveBeenCalledTimes(1);
  });
});

it.each([
  ['fr', 'Préparation de votre demande', 'Suivez sa réponse ici.'],
  ['en', 'Preparing your request', 'Follow the reply here.'],
])('identifies first-request preparation before a reply exists (%s)', (language, title, replyHint) => {
  const stop = vi.fn();

  try {
    renderRunStatus(stop, true, language);
    expect(screen.getByRole('status').querySelector('strong')?.textContent).toBe(title);
    expect(screen.getByRole('status').textContent).not.toContain(replyHint);
    fireEvent.click(screen.getByRole('button', { name: 'Stop Claude' }));
    expect(stop).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
  }
});
