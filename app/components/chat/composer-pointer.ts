import type { MouseEvent } from 'react';

/*
 * Blurring the draft collapses the on-screen keyboard between mousedown
 * and click. Keep the original target under the finger until activation.
 * The return button also disappears when it reaches the bottom. Keep the
 * draft focused even without an on-screen keyboard in that case.
 * Leave click, native keyboard activation and cancelled touches alone.
 */
export function keepComposerFocus(event: MouseEvent<HTMLButtonElement>) {
  if (
    event.button === 0 &&
    (document.documentElement.dataset.vcClavier === 'ouvert' ||
      event.currentTarget.matches('.bolt-agent-scroll-to-bottom')) &&
    document.activeElement?.matches('.bolt-project-chatbox textarea')
  ) {
    event.preventDefault();
  }
}
