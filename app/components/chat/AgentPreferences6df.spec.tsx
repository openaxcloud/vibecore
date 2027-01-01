/**
 * @vitest-environment jsdom
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChatBox } from './ChatBox';
import { I18nextProvider } from 'react-i18next';
import { createI18nInstance } from '~/lib/i18n/runtime';

vi.mock('remix-utils/client-only', () => ({
  ClientOnly: ({ children }: { children: () => React.ReactNode }) => <>{children()}</>,
}));

vi.mock('./APIKeyManager', () => ({ APIKeyManager: () => null }));
vi.mock('./ComposerMentionsOverlay', () => ({ ComposerMentionsOverlay: () => null }));
vi.mock('./ComposerSlashOverlay', () => ({ ComposerSlashOverlay: () => null }));
vi.mock('./ScreenshotStateManager', () => ({ ScreenshotStateManager: () => null }));
vi.mock('./SendButton.client', () => ({
  SendButton: ({ show, disabled, onClick }: React.ButtonHTMLAttributes<HTMLButtonElement> & { show: boolean }) =>
    show ? (
      <button type="button" disabled={disabled} onClick={onClick}>
        Send message
      </button>
    ) : null,
}));
vi.mock('./MCPTools', () => ({
  McpTools: ({ triggerLabel = 'MCP tools' }: { triggerLabel?: string }) => (
    <button type="button">{triggerLabel}</button>
  ),
}));
vi.mock('./SupabaseConnection', () => ({ SupabaseConnection: () => <button type="button">Supabase</button> }));
vi.mock('./WebSearch.client', () => ({
  WebSearch: ({ triggerLabel = 'Fetch URL' }: { triggerLabel?: string }) => (
    <button type="button">{triggerLabel}</button>
  ),
}));
vi.mock('~/lib/stores/settings', () => ({ LOCAL_PROVIDERS: [] }));
vi.mock('~/components/ui/ColorSchemeDialog', () => ({
  ColorSchemeDialog: ({ triggerLabel = 'Design palette' }: { triggerLabel?: string }) => (
    <button type="button">{triggerLabel}</button>
  ),
}));
vi.mock('~/components/workbench/ExpoQrModal', () => ({ ExpoQrModal: () => null }));

/*
 * The mic button feature-detects the Web Speech API and hides itself when it
 * is absent (e.g. Firefox). jsdom has neither constructor, so stub one before
 * any render — the detection caches once per module load.
 */
(window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition = class {};

type ChatBoxTestProps = React.ComponentProps<typeof ChatBox>;

const baseProps: ChatBoxTestProps = {
  isModelSettingsCollapsed: false,
  setIsModelSettingsCollapsed: vi.fn(),
  provider: { name: 'OpenAI' },
  providerList: [{ name: 'OpenAI' }],
  modelList: [{ name: 'gpt-5.5' }],
  apiKeys: {},
  isModelLoading: undefined,
  onApiKeysChange: vi.fn(),
  uploadedFiles: [],
  imageDataList: [],
  textareaRef: React.createRef<HTMLTextAreaElement>(),
  input: 'Build the dashboard',
  handlePaste: vi.fn(),
  TEXTAREA_MIN_HEIGHT: 76,
  TEXTAREA_MAX_HEIGHT: 220,
  isStreaming: false,
  handleSendMessage: vi.fn(),
  isListening: false,
  startListening: vi.fn(),
  stopListening: vi.fn(),
  chatStarted: true,
  qrModalOpen: false,
  setQrModalOpen: vi.fn(),
  handleFileUpload: vi.fn(),
  setProvider: vi.fn(),
  model: 'gpt-5.5',
  setModel: vi.fn(),
  setUploadedFiles: vi.fn(),
  setImageDataList: vi.fn(),
  handleInputChange: vi.fn(),
  handleStop: vi.fn(),
  enhancingPrompt: false,
  enhancePrompt: vi.fn(),
  onWebSearchResult: vi.fn(),
  chatMode: 'build',
  setChatMode: vi.fn(),
  projectIdeMode: true,
  planFirstEnabled: false,
  onPlanFirstChange: vi.fn(),

  /*
   * The IDE composer wires the Agent/Assistant mode dropdown plus a SEPARATE
   * standalone Plan-first toggle beside it (Replit parity). agentMode/
   * setAgentMode drive the dropdown; planFirstEnabled/onPlanFirstChange drive
   * the standalone Plan toggle.
   */
  agentMode: 'agent',
  setAgentMode: vi.fn(),
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

describe.each(['fr', 'en'] as const)('fixture preferences %s', (locale) => {
  const warning = locale === 'fr' ? 'Enregistrement des réglages de l’agent non confirmé.' : 'Your agent settings may not have been saved.';
  const mount = () => {
    const view = render(<I18nextProvider i18n={createI18nInstance(locale)}><ChatBox {...baseProps} /></I18nextProvider>);
    fireEvent.click(screen.getByTestId('agent-mode-advanced'));
    return view;
  };
  const lite = () => screen.getByTestId('feuille-mode-lite');
  it.each([200, 503])('choix et relecture avec réponse %i', async (status) => {
    const patch = vi.fn().mockResolvedValueOnce({status, ok: status === 200});
    vi.stubGlobal('fetch', patch);
    const first = mount();
    await act(async () => { fireEvent.click(lite()); });
    expect(lite().getAttribute('aria-checked')).toBe('true');
    first.unmount();
    mount();
    expect(lite().getAttribute('aria-checked')).toBe('true');
    expect(screen.queryAllByText(warning)).toHaveLength(status === 200 ? 0 : 1);
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch.mock.calls[0][1].method).toBe('PATCH');
    expect(Object.keys(JSON.parse(patch.mock.calls[0][1].body).preferences)).toEqual(['agentMode']);
  });
});
