/**
 * @vitest-environment jsdom
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChatBox } from './ChatBox';
import { dispatchAfterCreation } from './active-conversation';
import { useImageReads } from './useImageReads';
import { useSendPreparation } from './useSendPreparation';
import { useKeybindings } from '~/lib/hooks/useKeybindings';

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
  imageReads: { remove: vi.fn(), add: vi.fn(), cancel: vi.fn(), busy: false, blocksSend: () => false },
  handleFileUpload: vi.fn(),
  setProvider: vi.fn(),
  model: 'gpt-5.5',
  setModel: vi.fn(),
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

function renderChatBox(overrides: Partial<ChatBoxTestProps> = {}) {
  return render(<ChatBox {...baseProps} {...overrides} />);
}

describe('<ChatBox /> toolbar', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    window.localStorage.clear();
  });

  it.each(['double', 'cancel', 'quota', 'replace'])('protects the reserved image through %s', async (scenario) => {
    const gate = Promise.withResolvers<string>();
    const append = vi.fn();
    const ready = new File(['A'], 'a.png', { type: 'image/png' });

    let quota = false;
    let send!: () => Promise<void>;
    let images!: ReturnType<typeof useImageReads>;

    function Composer() {
      const submission = useSendPreparation();
      images = useImageReads('project', 'en');

      const target = React.useRef<{ generation: number; operation: AbortController | null; id?: string }>({
        generation: 0,
        operation: null,
      });

      send = async () => {
        const selection = images.snapshot();

        if (!selection) {
          return;
        }

        const reservation = submission.reserve(selection);

        if (!reservation) {
          return;
        }

        target.current.operation = reservation.operation;

        try {
          await dispatchAfterCreation(
            () => ({ ...target.current }),
            async () => {
              target.current.id = await gate.promise;
              return target.current.id;
            },
            async () => {
              if (!quota && reservation.accept()) {
                append(selection.options);
                expect(reservation.accept()).toBe(false);
              }
            },
          );
        } finally {
          reservation.release();
        }
      };

      return (
        <ChatBox
          {...baseProps}
          input="Keep the text"
          imageReads={images}
          imageDataList={images.images}
          uploadedFiles={images.files}
          handleSendMessage={send}
          cancelPendingSend={submission.pending ? submission.cancel : undefined}
        />
      );
    }

    render(<Composer />);
    await act(async () => {
      await images.add(ready, 'failure');
    });

    const editor = screen.getByRole('textbox') as HTMLTextAreaElement;
    const button = screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement;

    let first!: Promise<void>;

    act(() => {
      first = send();
      void send();
    });
    expect(button.disabled).toBe(true);
    fireEvent.keyDown(editor, { key: 'Enter' });
    fireEvent.click(button);
    expect(append).not.toHaveBeenCalled();
    expect(images.files).toEqual([ready]);

    if (scenario === 'cancel' || scenario === 'replace') {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel send' }));
      expect(button.disabled).toBe(false);
    }

    if (scenario === 'replace') {
      fireEvent.click(screen.getByRole('button', { name: 'Remove a.png' }));
      await act(async () => {
        await images.add(new File(['B'], 'b.png', { type: 'image/png' }), 'failure');
      });
      fireEvent.click(button);
    }

    quota = scenario === 'quota';
    await act(async () => {
      gate.resolve('thread');
      await first;
    });

    expect(editor.value).toBe('Keep the text');
    expect(button.disabled).toBe(false);

    if (scenario === 'cancel' || scenario === 'quota') {
      expect(append).not.toHaveBeenCalled();
      expect(images.files).toEqual([ready]);
    } else {
      expect(append).toHaveBeenCalledTimes(1);
      expect(append.mock.calls[0][0].experimental_attachments[0].name).toBe(scenario === 'replace' ? 'b.png' : 'a.png');
      expect(images.files).toEqual([]);
    }
  });

  it('holds the draft and both send controls until a pending image is cancelled', () => {
    const cancel = vi.fn();
    const input = 'Keep my draft';

    const { rerender } = renderChatBox({
      input,
      imageReads: { remove: vi.fn(), add: vi.fn(), busy: true, blocksSend: () => true, cancel },
    });

    const editor = screen.getByRole('textbox') as HTMLTextAreaElement;
    const send = screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement;

    expect(send.disabled).toBe(true);
    fireEvent.click(send);
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(baseProps.handleSendMessage).not.toHaveBeenCalled();
    expect(editor.value).toBe(input);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel pending images' }));
    expect(cancel).toHaveBeenCalledOnce();
    rerender(<ChatBox {...baseProps} input={input} />);
    expect(editor.value).toBe(input);
    expect(send.disabled).toBe(false);
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(baseProps.handleSendMessage).toHaveBeenCalledOnce();
  });

  it('returns focus to the attachment picker when the focused preview is removed', () => {
    renderChatBox({
      uploadedFiles: [new File(['test'], 'tiny.png', { type: 'image/png' })],
      imageDataList: ['data:image/png;base64,AA=='],
    });

    const remove = screen.getByRole('button', { name: 'Remove tiny.png' });
    remove.focus();
    fireEvent.click(remove);
    expect(baseProps.imageReads.remove).toHaveBeenCalledWith(0);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Attach images' }));
    expect(baseProps.handleSendMessage).not.toHaveBeenCalled();
  });

  it('leaves IME confirmation to the editor and sends only on the next ordinary Enter', () => {
    const handleSendMessage = vi.fn();
    renderChatBox({ handleSendMessage, input: 'Été 日本語' });

    const editor = screen.getByRole('textbox');

    fireEvent.compositionStart(editor);
    expect(fireEvent.keyDown(editor, { key: 'Enter', isComposing: true })).toBe(true);
    fireEvent.compositionEnd(editor);
    expect(fireEvent.keyDown(editor, { key: 'Enter', isComposing: false, keyCode: 229 })).toBe(true);
    expect(handleSendMessage).not.toHaveBeenCalled();

    expect(fireEvent.keyDown(editor, { key: 'Enter', keyCode: 13 })).toBe(false);
    expect(handleSendMessage).toHaveBeenCalledTimes(1);
  });

  it('can stop an active request even when no providers are available for new requests', () => {
    const handleStop = vi.fn();
    const { unmount } = renderChatBox({ isStreaming: true, providerList: [], input: '', handleStop });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    expect(handleStop).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(handleStop).toHaveBeenCalledTimes(1);
    unmount();
    renderChatBox({ providerList: [], input: 'Next turn' });
    expect(screen.getByRole('button', { name: 'Send message' }).hasAttribute('disabled')).toBe(true);
  });

  it('keeps the IDE composer to a single control row — selectors left, actions right', () => {
    const { container } = renderChatBox();

    expect(screen.queryByText(/Use Shift \+ Return a new line/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'Attach images' }).getAttribute('data-vc-tooltip')).toBe('Attach images');

    /*
     * Composer compact : la rangée porte DEUX étiquettes de sélection à gauche
     * (mode d'exécution, puis mode de puissance) et les actions à droite. Le
     * segmenté Léger/Économique/Puissance, le coût et « Planifier » se replient
     * dans le popover « Avancé » — ils ne doivent plus occuper de rangée.
     */
    const primary = container.querySelector('.bolt-chatbox-toolbar-primary') as HTMLElement;
    const secondary = container.querySelector('.bolt-chatbox-toolbar-secondary') as HTMLElement;

    const modeTrigger = primary.querySelector('.bolt-chatbox-mode-trigger') as HTMLElement;
    expect(modeTrigger.textContent).toContain('Agent');
    expect(modeTrigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(modeTrigger.getAttribute('data-mode')).toBe('agent');

    const powerTrigger = within(primary).getByTestId('agent-mode-advanced');
    expect(powerTrigger.getAttribute('aria-label')).toBe('Agent mode: Power. Opens advanced settings.');
    expect(powerTrigger.getAttribute('aria-expanded')).toBe('false');

    // Les actions sont à DROITE, pas mélangées aux sélecteurs.
    expect(within(secondary).getByRole('button', { name: 'Attach images' })).toBeTruthy();
    expect(within(secondary).getByRole('button', { name: 'Dictate a message' })).toBeTruthy();
    expect(within(secondary).getByRole('button', { name: 'More composer & tools' }).getAttribute('aria-haspopup')).toBe(
      'menu',
    );
    expect(within(primary).queryByRole('button', { name: 'Attach images' })).toBeNull();

    // Rien de repliable ne reste dans la rangée au repos.
    expect(within(primary).queryByRole('radiogroup', { name: /Agent mode/i })).toBeNull();
    expect(within(primary).queryByRole('button', { name: 'Plan' })).toBeNull();
    expect(primary.textContent).not.toMatch(/\$/);

    /*
     * Le bouton « i » quitte la rangée de l'IDE : le raccourci reste porté par
     * le champ, là où il s'utilise.
     */
    expect(screen.queryByRole('button', { name: 'Composer shortcuts' })).toBeNull();
    expect(screen.getByRole('textbox', { name: /agent/i }).getAttribute('title')).toBe(
      'Shift + Return inserts a new line',
    );
  });

  it('keeps the newline-hint button on the standalone composer', () => {
    renderChatBox({ projectIdeMode: false });

    const shortcuts = screen.getByRole('button', { name: 'Composer shortcuts' });

    expect(shortcuts.getAttribute('data-vc-tooltip')).toBe('Shift + Return inserts a new line');
    expect(shortcuts.getAttribute('data-vc-tooltip-locked')).toBe('true');
  });

  it('groups secondary composer tools inside the overflow menu', () => {
    renderChatBox();

    fireEvent.click(screen.getByRole('button', { name: 'More composer & tools' }));

    const menu = screen.getByRole('menu', { name: 'Composer tools' });

    expect(within(menu).getByText('Design palette')).toBeTruthy();
    expect(within(menu).getByText('MCP tools')).toBeTruthy();
    expect(within(menu).getByText('Fetch URL')).toBeTruthy();
    expect(within(menu).getByText('Enhance prompt')).toBeTruthy();
    expect(within(menu).getByText('Hide agent settings')).toBeTruthy();

    /*
     * In the IDE composer the mic is surfaced directly on the toolbar bar
     * (Replit parity), so Speech is intentionally omitted from this menu to
     * avoid a duplicate — it lives on the primary bar instead.
     */
    expect(within(menu).queryByText('Dictate')).toBeNull();
    expect(screen.getByRole('button', { name: 'Dictate a message' })).toBeTruthy();
  });

  it.each(['Agent', 'Power'])('switches from %s without pointer events and gives Escape to the last menu', (from) => {
    const runAction = vi.fn();
    const onAgentPowerChange = vi.fn();

    function Harness() {
      useKeybindings({
        bindings: [{ combo: 'escape', action: 'overlay.close', label: '', description: '', category: 'Help' }],
        getContext: () => ({}),
        runAction,
      });

      return <ChatBox {...baseProps} onAgentPowerChange={onAgentPowerChange} />;
    }

    render(<Harness />);

    const agent = screen.getByRole('button', { name: 'Agent' });
    const power = screen.getByTestId('agent-mode-advanced');
    const [first, last] = from === 'Agent' ? [agent, power] : [power, agent];
    const panel = (button: HTMLElement) => document.getElementById(button.getAttribute('aria-controls')!);

    first.focus();
    fireEvent.click(first, { detail: 0 });
    expect(panel(first)).toBeTruthy();
    last.focus();
    fireEvent.click(last, { detail: 0 });
    expect(first.getAttribute('aria-expanded')).toBe('false');
    expect(panel(first)).toBeNull();
    expect(panel(last)).toBeTruthy();
    expect(document.activeElement).toBe(last);

    fireEvent.keyDown(last, { key: 'Escape' });
    expect(panel(last)).toBeNull();
    expect(document.activeElement).toBe(last);
    expect(runAction).not.toHaveBeenCalled();
    fireEvent.keyDown(last, { key: 'Escape' });
    expect(runAction.mock.calls.map(([action]) => action)).toEqual(['overlay.close']);
    expect(baseProps.setAgentMode).not.toHaveBeenCalled();
    expect(onAgentPowerChange).not.toHaveBeenCalled();
  });

  it('closes pointer-open tools from the focused opener before global Escape runs', () => {
    const runAction = vi.fn();

    function Harness() {
      useKeybindings({
        bindings: [
          { combo: 'escape', action: 'overlay.close', label: '', description: '', category: 'Help' },
          { combo: 'cmd+s', action: 'file.save', label: '', description: '', category: 'File' },
        ],
        getContext: () => ({}),
        runAction,
      });

      return <ChatBox {...baseProps} />;
    }

    render(<Harness />);

    const opener = screen.getByRole('button', { name: 'More composer & tools' });
    opener.focus();
    fireEvent.click(opener, { detail: 1 });

    expect(screen.getByRole('menu', { name: 'Composer tools' })).toBeTruthy();
    expect(document.activeElement).toBe(opener);

    fireEvent.keyDown(opener, { key: 's', ctrlKey: true });
    expect(runAction.mock.calls.map(([action]) => action)).toEqual(['file.save']);
    fireEvent.keyDown(opener, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Composer tools' })).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(runAction.mock.calls.map(([action]) => action)).toEqual(['file.save']);

    fireEvent.keyDown(opener, { key: 'Escape' });
    expect(runAction.mock.calls.map(([action]) => action)).toEqual(['file.save', 'overlay.close']);
    expect(baseProps.handleSendMessage).not.toHaveBeenCalled();
  });

  it('toggles Plan first from inside the Advanced popover (Replit parity)', () => {
    const onPlanFirstChange = vi.fn();
    renderChatBox({ planFirstEnabled: false, onPlanFirstChange });

    // Replié au repos : le bouton n'occupe plus une rangée à lui.
    expect(screen.queryByRole('button', { name: 'Plan' })).toBeNull();

    fireEvent.click(screen.getByTestId('agent-mode-advanced'));

    const planToggle = screen.getByRole('button', { name: 'Plan' });
    expect(planToggle.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(planToggle);
    expect(onPlanFirstChange).toHaveBeenCalledWith(true);
  });

  it('shows the Plan toggle pressed when plan-first is on, and turns it off', () => {
    const onPlanFirstChange = vi.fn();
    renderChatBox({ planFirstEnabled: true, onPlanFirstChange });

    fireEvent.click(screen.getByTestId('agent-mode-advanced'));

    const planToggle = screen.getByRole('button', { name: 'Plan' });
    expect(planToggle.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(planToggle);
    expect(onPlanFirstChange).toHaveBeenCalledWith(false);

    // The Agent/Assistant dropdown no longer carries a Plan mode.
    fireEvent.click(screen.getByRole('button', { name: /Agent/, expanded: false }));

    const menu = screen.getByRole('menu', { name: 'Agent mode' });
    expect(within(menu).queryByRole('menuitemradio', { name: /Plan/ })).toBeNull();
  });
});

describe('<ChatBox /> agent power controls', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    window.localStorage.clear();
  });

  it('renders the AGM segmented mode control + Advanced popover in the IDE composer', () => {
    renderChatBox();

    /*
     * AGM: the three MODES (Lite/Power/Power) are a visible segmented
     * control — never a model name — and the two switches (High effort, Turbo)
     * live behind the Advanced popover. The live cost estimate stays visible.
     */
    // Replié au repos ; l'étiquette de la rangée ouvre le panneau.
    expect(screen.queryByRole('radiogroup', { name: /Agent mode/i })).toBeNull();
    fireEvent.click(screen.getByTestId('agent-mode-advanced'));

    const segmented = screen.getByRole('radiogroup', { name: /Agent mode/i });
    expect(within(segmented).getByRole('radio', { name: /Power/i }).getAttribute('aria-checked')).toBe('true');
    expect(within(segmented).getByRole('radio', { name: /^Lite/i })).toBeTruthy();
    expect(within(segmented).getByRole('radio', { name: /^Power/i })).toBeTruthy();

    /*
     * Les deux interrupteurs vivent désormais sur le SECOND écran de la feuille
     * (décision d'Avi, structure à deux écrans) : le premier écran ne porte que
     * les modes et leurs deux entrées. Ils ne sont pas dupliqués — la feuille
     * rend le même JSX que le panneau de bureau.
     */
    fireEvent.click(screen.getByTestId('feuille-entree-avance'));
    expect(screen.getByRole('switch', { name: /High effort/i })).toBeTruthy();
    expect(screen.getByRole('switch', { name: /Turbo/i })).toBeTruthy();
    fireEvent.click(screen.getByTestId('feuille-retour'));

    // No model name anywhere in the composer — the product rule.
    expect(document.body.textContent).not.toMatch(/claude|gpt-|anthropic|openai|gemini/i);

    /*
     * Le coût vit désormais dans le popover, plus dans la rangée : c'est la
     * ligne « Estimated » du panneau qui le porte. economy (×1) × $0.25 de base,
     * +30 % de marge IA serveur → ceil(33¢) = $0.33.
     */
    const panel = screen.getByRole('dialog', { name: /Agent settings|Advanced/i });
    expect(panel.textContent).toContain('~$0.33');
  });

  it('does not render the power controls outside the IDE composer', () => {
    renderChatBox({ projectIdeMode: false });
    expect(screen.queryByTestId('agent-mode-advanced')).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: /Agent mode/i })).toBeNull();
  });

  it('never allows Turbo outside Power and reports High effort through the legacy wire field', () => {
    const onAgentPowerChange = vi.fn();
    renderChatBox({ onAgentPowerChange });

    fireEvent.click(screen.getByTestId('agent-mode-advanced'));
    fireEvent.click(screen.getByTestId('feuille-entree-avance'));

    // Power: Turbo is locked (Power only)…
    const turbo = screen.getByRole('switch', { name: /Turbo/i });
    expect(turbo.hasAttribute('disabled')).toBe(true);

    // …but High effort is togglable and mirrors onto highPowerModel (wire compat).
    fireEvent.click(screen.getByRole('switch', { name: /High effort/i }));
    expect(onAgentPowerChange).toHaveBeenCalledWith(
      expect.objectContaining({ highEffort: true, highPowerModel: true }),
    );
  });

  it('honors a parent-controlled power value (Turbo in Power mode)', () => {
    renderChatBox({
      agentPower: {
        highEffort: false,
        highPowerModel: false,
        extendedThinking: false,
        turboMode: true,
        buildTier: 'max',
      },
      onAgentPowerChange: vi.fn(),
    });

    fireEvent.click(screen.getByTestId('agent-mode-advanced'));
    fireEvent.click(screen.getByTestId('feuille-entree-avance'));

    expect(screen.getByRole('switch', { name: /Turbo/i }).getAttribute('aria-checked')).toBe('true');
  });
});
