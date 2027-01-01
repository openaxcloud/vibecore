/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createInstance } from 'i18next';
import React, { type ReactNode } from 'react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { afterEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
}));

vi.mock('react-toastify', () => ({
  toast: {
    error: (...args: unknown[]) => mocks.toastError(...args),
  },
}));

vi.mock('remix-utils/client-only', () => ({
  ClientOnly: ({ children }: { children: () => ReactNode }) => <>{children()}</>,
}));

const agentPowerProps = vi.hoisted(() => ({ current: undefined as Record<string, any> | undefined }));

vi.mock('./AgentPowerControls', () => ({
  AgentPowerControls: (props: Record<string, any>) => {
    agentPowerProps.current = props;
    return null;
  },
}));
vi.mock('./APIKeyManager', () => ({ APIKeyManager: () => null }));
vi.mock('./ChatBoxModeDropdown', () => ({ ChatBoxModeDropdown: () => null }));
vi.mock('./ComposerMentionsOverlay', () => ({ ComposerMentionsOverlay: () => null }));
vi.mock('./ComposerSlashOverlay', () => ({ ComposerSlashOverlay: () => null }));
vi.mock('./MCPTools', () => ({
  McpTools: ({ triggerLabel }: { triggerLabel: string }) => <button type="button">{triggerLabel}</button>,
}));
vi.mock('./ScreenshotStateManager', () => ({ ScreenshotStateManager: () => null }));
vi.mock('./SendButton.client', () => ({ SendButton: () => null }));
vi.mock('./SpeechRecognition', () => ({
  SpeechRecognitionButton: ({ triggerLabel }: { triggerLabel?: string }) =>
    triggerLabel ? <button type="button">{triggerLabel}</button> : null,
}));
vi.mock('./SupabaseConnection', () => ({ SupabaseConnection: () => null }));
vi.mock('./WebSearch.client', () => ({
  WebSearch: ({ triggerLabel }: { triggerLabel: string }) => <button type="button">{triggerLabel}</button>,
}));
vi.mock('~/components/ui/ColorSchemeDialog', () => ({ ColorSchemeDialog: () => null }));
vi.mock('~/components/workbench/ExpoQrModal', () => ({ ExpoQrModal: () => null }));
vi.mock('~/lib/stores/settings', () => ({ LOCAL_PROVIDERS: [] }));

import { ChatBox } from './ChatBox';
import { decideImageAttachment } from './image-attachments';

type ChatBoxProps = React.ComponentProps<typeof ChatBox>;

const baseProps: ChatBoxProps = {
  isModelSettingsCollapsed: false,
  setIsModelSettingsCollapsed: vi.fn(),
  provider: { name: 'OpenAI' },
  providerList: [{ name: 'OpenAI' }],
  modelList: [],
  apiKeys: {},
  isModelLoading: undefined,
  onApiKeysChange: vi.fn(),
  uploadedFiles: [],
  imageDataList: [],
  textareaRef: React.createRef<HTMLTextAreaElement>(),
  input: '',
  handlePaste: vi.fn(),
  TEXTAREA_MIN_HEIGHT: 44,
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
  setUploadedFiles: vi.fn(),
  setImageDataList: vi.fn(),
  handleInputChange: vi.fn(),
  handleStop: vi.fn(),
  enhancingPrompt: false,
  enhancePrompt: vi.fn(),
  chatMode: 'build',
  setChatMode: vi.fn(),
  projectIdeMode: false,
};

afterEach(() => {
  cleanup();
  mocks.toastError.mockReset();
  vi.unstubAllGlobals();
});

it.each([
  ['fr', 'Joindre des images', 'Retirer', 'Sélectionnez un fichier image.'],
  ['en', 'Attach images', 'Remove', 'Select an image file.'],
] as const)('ordinary attachments %s', (language, attach, remove, message) => {
  const picker = vi.fn(),
    send = vi.fn();
  const decide = (file: File) =>
    decideImageAttachment({ fileType: file.type, fileSizeBytes: file.size, currentAttachmentCount: 0, language });
  for (const file of [
    new File(['test'], 'note.txt', { type: 'text/plain' }),
    new File(['test'], 'sample.pdf', { type: 'application/pdf' }),
  ]) {
    expect(decide(file)).toEqual({ action: 'reject', reason: 'invalid-type', message });
  }
  const img = new File(
    [
      Uint8Array.from(
        atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='),
        (c) => c.charCodeAt(0),
      ),
    ],
    'pixel.png',
    { type: 'image/png' },
  );
  expect(decide(img)).toEqual({ action: 'accept' });
  const i18n = createInstance();
  void i18n
    .use(initReactI18next)
    .init({ lng: language, resources: { en: { translation: {} }, fr: { translation: {} } }, initImmediate: false });
  function Preview() {
    const [files, setFiles] = React.useState([img]);
    const [data, setData] = React.useState([
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    ]);
    return (
      <ChatBox
        {...baseProps}
        handleFileUpload={picker}
        handleSendMessage={send}
        uploadedFiles={files}
        setUploadedFiles={setFiles}
        imageDataList={data}
        setImageDataList={setData}
      />
    );
  }
  render(
    <I18nextProvider i18n={i18n}>
      <Preview />
    </I18nextProvider>,
  );
  expect(screen.getByText(img.name).title).toBe(img.name);
  fireEvent.click(screen.getByRole('button', { name: remove + ' ' + img.name }));
  expect(screen.queryByText(img.name)).toBeNull();
  const button = screen.getByRole('button', { name: attach });
  fireEvent.click(button);
  expect(picker).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
});
