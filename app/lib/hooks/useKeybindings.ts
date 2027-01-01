import { useEffect } from 'react';

import {
  findKeybinding,
  isEditableKeybindingTarget,
  isTerminalKeyEventTarget,
  serializeKeyEvent,
  type Keybinding,
  type KeybindingContext,
} from '~/lib/keybindings';

/**
 * Decide how the global capture-phase listener should treat a matched binding when
 * the keydown event originated inside an editable element (input/textarea/contenteditable).
 *
 * The `overlay.close` (Escape) binding is the only one allowed to run while focus is in an
 * editable element, because closing an open overlay should win over native input behavior.
 * BUT when no overlay is actually open, Escape must fall through to the focused input and to
 * bubbling child handlers (IME composition cancel, inline-rename cancel, dropdown close, …).
 * Calling preventDefault()/stopPropagation() in that case silently breaks all of them.
 *
 * Returns:
 *  - 'ignore'   — not an editable target, no special handling needed; caller proceeds normally.
 *  - 'skip'     — editable target + this binding must not run here; caller returns early.
 *  - 'passthrough' — editable target + run the action WITHOUT preventDefault/stopPropagation,
 *                    so the native event still reaches the input and child handlers.
 *  - 'handle'   — editable target + run the action and suppress the native event.
 */
export type EditableTargetDisposition = 'ignore' | 'skip' | 'passthrough' | 'handle';

export function resolveEditableTargetDisposition({
  editableTarget,
  commandLike,
  binding,
  overlayOpen,
}: {
  editableTarget: boolean;
  commandLike: boolean;
  binding: Pick<Keybinding, 'action'>;
  overlayOpen: boolean;
}): EditableTargetDisposition {
  if (!editableTarget) {
    return 'ignore';
  }

  // Command-like combos (cmd/ctrl/alt) are intentional global shortcuts even inside inputs.
  if (commandLike) {
    return 'handle';
  }

  if (binding.action !== 'overlay.close') {
    // Plain keys typed into an input belong to the input, not to a global shortcut.
    return 'skip';
  }

  /*
   * overlay.close (Escape) inside an input: only hijack the event when there is actually an
   * overlay to close. Otherwise let Escape reach the input and any bubbling child handlers.
   */
  return overlayOpen ? 'handle' : 'passthrough';
}

/**
 * Best-effort detection of an open modal overlay. The command palette is surfaced through
 * `KeybindingContext.commandPaletteOpen`; any other `aria-modal` dialog (keyboard shortcuts
 * reference, etc.) is detected from the DOM so Escape still closes it even while focus sits in
 * one of its own inputs.
 */
export function isOverlayOpen(context: KeybindingContext): boolean {
  if (context.commandPaletteOpen) {
    return true;
  }

  if (typeof document === 'undefined') {
    return false;
  }

  return document.querySelector('[role="dialog"][aria-modal="true"]') !== null;
}

export function useKeybindings({
  enabled = true,
  bindings,
  getContext,
  runAction,
}: {
  enabled?: boolean;
  bindings: Keybinding[];
  getContext: () => KeybindingContext;
  runAction: (action: string, binding: Keybinding, event: KeyboardEvent) => void;
}) {
  useEffect(() => {
    if (!enabled) {
      return undefined;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      const editableTarget = isEditableKeybindingTarget(event.target);

      const baseContext = getContext();

      const context: KeybindingContext = {
        ...baseContext,
        isEditableTarget: editableTarget,

        /*
         * Derive terminal focus from the event target itself: consumers compute
         * focusTarget from the active workspace panel, which can say 'editor'
         * while the user is actually typing in the bottom terminal. Bindings
         * with terminal-sensitive `when` clauses (e.g. ⌘K) need the real focus.
         */
        focusTarget: isTerminalKeyEventTarget(event.target) ? 'terminal' : baseContext.focusTarget,
      };

      const binding = findKeybinding(bindings, serializeKeyEvent(event), context);

      if (!binding) {
        return;
      }

      if (
        binding.action === 'agent.focus' ||
        binding.action === 'git.open' ||
        binding.action.startsWith('tab.focus.')
      ) {
        if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) {
          return;
        }

        // Only the command palette explicitly hands its input focus to the agent.
        if (
          binding.action === 'agent.focus' &&
          editableTarget &&
          !context.commandPaletteOpen &&
          !(event.target instanceof Element && event.target.closest('.bolt-project-agent-composer'))
        ) {
          return;
        }
      }

      /*
       * Radix dialogs own Escape dismissal (including nested layers). Window
       * capture must not consume it before their content/document listeners.
       * The composer tools menu also owns Escape and restores its opener focus.
       * Agent settings own their first panel, portalled subpanel and open trigger.
       * Shell menus and the file breadcrumb also own dismissal and return focus.
       * Other shortcuts and custom IDE overlays retain their existing routing.
       */
      if (
        event.key === 'Escape' &&
        binding.action === 'overlay.close' &&
        event.target instanceof Element &&
        (event.target.closest('[role="dialog"]')?.getAttribute('data-state') === 'open' ||
          event.target.closest('[data-testid="composer-tools-menu"][role="menu"]') !== null ||
          event.target.closest('[data-escape-owner="agent-settings"]') !== null ||
          event.target.closest(
            '[data-ide-escape-owner="terminal-menu"], [data-ide-escape-owner="file-breadcrumb"], [data-ide-escape-owner="file-context-menu"], [data-ide-escape-owner="composer-tools"], [data-ide-escape-owner="add-tab-menu"]',
          ) !== null ||
          (event.target === document.body &&
            document.querySelector('[role="dialog"][data-escape-owner="agent-settings"]') !== null))
      ) {
        return;
      }

      const commandLike = event.metaKey || event.ctrlKey || event.altKey;

      const disposition = resolveEditableTargetDisposition({
        editableTarget,
        commandLike,
        binding,
        overlayOpen: editableTarget && !commandLike ? isOverlayOpen(context) : false,
      });

      if (disposition === 'skip') {
        return;
      }

      /*
       * 'passthrough' runs the action but leaves the native event intact so Escape still
       * reaches the focused input and bubbling child handlers (no preventDefault/stopPropagation).
       */
      if (disposition !== 'passthrough' && binding.preventDefault !== false) {
        event.preventDefault();
        event.stopPropagation();
      }

      runAction(binding.action, binding, event);
    };

    window.addEventListener('keydown', onKeyDown, { capture: true });

    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [bindings, enabled, getContext, runAction]);
}
