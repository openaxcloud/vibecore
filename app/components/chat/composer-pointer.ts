import type { MouseEvent } from 'react';

/*
 * Blurring the draft collapses the on-screen keyboard between mousedown
 * and click. Keep the original target under the finger until activation.
 * Leave click, native keyboard activation and cancelled touches alone.
 */
export function keepComposerFocus(event: MouseEvent<HTMLButtonElement>) {
  if (
    event.button === 0 &&
    document.documentElement.dataset.vcClavier === 'ouvert' &&
    document.activeElement?.matches('.bolt-project-chatbox textarea')
  ) {
    event.preventDefault();
  }
}
