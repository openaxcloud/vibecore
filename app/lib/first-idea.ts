import { clearHomeReview } from '~/utils/idee-relayee';

// One draft per document. A new form entry replaces the previous one.
export const firstIdea = {
  current: null as { userId: string; entry: string; text: string } | null,
};

const channelName = 'vibecore.first-idea.logout';

let channel: BroadcastChannel | undefined;

// Keep the receiver while the document lives, including when the form is unmounted.
export function observeFirstIdeaLogout(onLogout: () => void) {
  if (typeof BroadcastChannel === 'undefined') {
    return undefined;
  }

  if (!channel) {
    channel = new BroadcastChannel(channelName);

    channel.onmessage = () => {
      clearHomeReview();
      firstIdea.current = null;
    };
  }

  channel.addEventListener('message', onLogout);

  return () => channel?.removeEventListener('message', onLogout);
}

export function notifyFirstIdeaLogout() {
  clearHomeReview();

  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
    return;
  }

  const sender = new BroadcastChannel(channelName);
  sender.postMessage(null);
  sender.close();
}
